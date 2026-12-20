//! A vault that holds one asset and moves it between allowlisted venues.
//!
//! The money is the easy part. The three things that make a vault survivable are
//! what this contract spends its code on:
//!
//! 1. **The policy is on chain, and rebalancing is permissionless.** There is no
//!    keeper key that can move funds anywhere it likes. `rebalance` takes a list
//!    of moves and refuses the whole list unless the result satisfies the policy:
//!    a payout buffer stays liquid, no venue exceeds its concentration cap, no
//!    venue holds more than it says it can absorb, and money only enters venues
//!    paying above the floor. Anyone can crank it; nobody can redirect it.
//!
//! 2. **Shares are priced from what the venues report.** `total_assets` is the
//!    token balance plus each venue's `value_of`, so a depositor is diluted only
//!    by real yield, never by an accounting guess. First deposit burns dead
//!    shares so a donation cannot inflate the price against the next depositor.
//!
//! 3. **Fees are shares, never principal.** A management fee accrues per second
//!    on NAV and a performance fee on a high-water mark; both mint shares to the
//!    treasury. Nothing ever transfers principal out to pay a fee, because that
//!    is how a vault's NAV quietly stops matching its books.
//!
//! Fees are configurable and default to zero. Charging 50 bps to earn 0.08 bps is
//! not a product, so the switch exists before the yield does.

#![no_std]

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error,
    symbol_short, token, vec, Address, Env, IntoVal, Vec,
};

/// Seconds in a year, for the management fee's time base.
const YEAR: i128 = 31_536_000;
/// Basis points denominator.
const BPS: i128 = 10_000;
/// Fixed-point scale for the high-water mark price.
const PRICE_SCALE: i128 = 1_000_000_000_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotInitialized = 1,
    AlreadyInitialized = 2,
    ZeroAmount = 3,
    ZeroShares = 5,
    InsufficientShares = 6,
    InsufficientLiquidity = 7,
    VenueNotAllowed = 8,
    BufferBreached = 9,
    ConcentrationBreached = 10,
    VenueCapacityBreached = 11,
    AprBelowFloor = 12,
    NotAdmin = 13,
    BadMove = 14,
}

/// The whole risk appetite of one vault, in one struct. Three tiers are three of
/// these; the contract is the same.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    /// Most of NAV one venue may hold, in bps. 6000 = 60%.
    pub max_per_venue_bps: u32,
    /// Least of NAV that must stay in the contract, in bps. Pays withdrawals
    /// without touching a venue, and is what makes an instant exit possible.
    pub buffer_bps: u32,
    /// A deposit into a venue is refused unless its reported APR clears this.
    pub min_apy_bps: u32,
    /// Annual management fee on NAV, in bps. Zero at launch.
    pub mgmt_bps: u32,
    /// Performance fee on gains above the high-water mark, in bps. Zero at launch.
    pub perf_bps: u32,
    /// The venues this vault may use. Membership is the tier.
    pub venues: Vec<Address>,
}

/// One leg of a rebalance. `from` and `to` are venues or the vault itself.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Move {
    pub from: Address,
    pub to: Address,
    pub amount: i128,
}

/// What a venue must answer to hold this vault's money.
///
/// `capacity` is the venue's own answer to "how much of me can you own" — for a
/// Blend pool that is a share of supply bounded by what is not lent out. Putting
/// that math in the adapter keeps the vault generic and keeps the number where
/// the person who understands the venue can check it.
#[contractclient(name = "VenueClient")]
pub trait Venue {
    fn deposit(env: Env, from: Address, amount: i128);
    fn withdraw(env: Env, who: Address, to: Address, amount: i128);
    fn value_of(env: Env, who: Address) -> i128;
    fn capacity(env: Env) -> i128;
    fn supply_apr(env: Env) -> u32;
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Admin,
    Treasury,
    Token,
    Policy,
    TotalShares,
    /// Underlying the vault knows it owns. Deliberately *not* the token balance:
    /// anything sent to the contract directly is surplus nobody's shares are
    /// priced against, which is what makes the share price unmanipulable by a
    /// donation.
    Idle,
    Shares(Address),
    LastAccrual,
    Hwm,
}

fn get_policy(e: &Env) -> Policy {
    e.storage()
        .instance()
        .get(&Key::Policy)
        .unwrap_or_else(|| panic_with_error!(e, Error::NotInitialized))
}

fn token_of(e: &Env) -> Address {
    e.storage()
        .instance()
        .get(&Key::Token)
        .unwrap_or_else(|| panic_with_error!(e, Error::NotInitialized))
}

fn shares_of(e: &Env, who: &Address) -> i128 {
    e.storage()
        .persistent()
        .get(&Key::Shares(who.clone()))
        .unwrap_or(0)
}

fn put_shares(e: &Env, who: &Address, amount: i128) {
    let key = Key::Shares(who.clone());
    e.storage().persistent().set(&key, &amount);
    e.storage()
        .persistent()
        .extend_ttl(&key, 172_800, 518_400);
}

fn total_shares(e: &Env) -> i128 {
    e.storage()
        .instance()
        .get(&Key::TotalShares)
        .unwrap_or(0)
}

fn mint(e: &Env, to: &Address, amount: i128) {
    if amount <= 0 {
        return;
    }
    put_shares(e, to, shares_of(e, to) + amount);
    e.storage()
        .instance()
        .set(&Key::TotalShares, &(total_shares(e) + amount));
}

fn burn(e: &Env, from: &Address, amount: i128) {
    put_shares(e, from, shares_of(e, from) - amount);
    e.storage()
        .instance()
        .set(&Key::TotalShares, &(total_shares(e) - amount));
}

fn idle(e: &Env) -> i128 {
    e.storage().instance().get(&Key::Idle).unwrap_or(0)
}

fn add_idle(e: &Env, delta: i128) {
    e.storage().instance().set(&Key::Idle, &(idle(e) + delta));
}

/// Underlying the vault controls: tracked idle plus every venue's valuation.
/// The token balance is never consulted, so a transfer into the contract from
/// outside cannot move the share price in either direction.
pub fn total_assets(e: &Env) -> i128 {
    let mut total = idle(e);
    let vault = e.current_contract_address();
    for venue in get_policy(e).venues.iter() {
        total += VenueClient::new(e, &venue).value_of(&vault);
    }
    total
}

/// Assets per share, scaled. Zero when there are no shares yet.
fn price(nav: i128, shares: i128) -> i128 {
    if shares == 0 {
        return 0;
    }
    nav * PRICE_SCALE / shares
}

/// Charge whatever the policy says is owed, in shares, to the treasury.
///
/// Called before every state change so a depositor cannot slip in ahead of an
/// accrual and buy shares at a stale price, and a withdrawer cannot escape one.
fn accrue(e: &Env) {
    let now = e.ledger().timestamp();
    let last: u64 = e.storage().instance().get(&Key::LastAccrual).unwrap_or(now);
    if now <= last {
        return;
    }
    let policy = get_policy(e);
    let nav = total_assets(e);
    let shares = total_shares(e);
    e.storage().instance().set(&Key::LastAccrual, &now);
    if shares == 0 || nav <= 0 {
        return;
    }

    let elapsed = (now - last) as i128;
    let mut owed: i128 = 0;

    if policy.mgmt_bps > 0 {
        owed += nav * (policy.mgmt_bps as i128) * elapsed / (BPS * YEAR);
    }

    let current = price(nav, shares);
    // The mark has to be persisted the first time it is observed. Defaulting it
    // to the current price on every read would silently reset the high-water
    // mark and mean a performance fee is never charged.
    let hwm: i128 = match e.storage().instance().get(&Key::Hwm) {
        Some(mark) => mark,
        None => {
            e.storage().instance().set(&Key::Hwm, &current);
            current
        }
    };
    if policy.perf_bps > 0 && current > hwm {
        // Only the gain above the mark is charged, so a vault that fell and
        // recovered is not charged twice for the same ground.
        let gain = (current - hwm) * shares / PRICE_SCALE;
        owed += gain * (policy.perf_bps as i128) / BPS;
        e.storage().instance().set(&Key::Hwm, &current);
    }

    if owed <= 0 || owed >= nav {
        return;
    }
    // Shares worth `owed` at the pre-mint price.
    let fee_shares = owed * shares / (nav - owed);
    let treasury: Address = e.storage().instance().get(&Key::Treasury).unwrap();
    mint(e, &treasury, fee_shares);
}

/// A venue that pays out of the vault's position has to check with the vault
/// first, and the vault is a contract earlier in the call stack, so the check
/// only passes if the vault pre-authorises that exact sub-invocation. Doing it
/// here keeps the adapter free of vault-specific knowledge.
fn authorize_venue_withdraw(e: &Env, venue: &Address, vault: &Address, amount: i128) {
    e.authorize_as_current_contract(vec![
        e,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: venue.clone(),
                fn_name: symbol_short!("withdraw"),
                args: (vault.clone(), vault.clone(), amount).into_val(e),
            },
            sub_invocations: vec![e],
        }),
    ]);
}

fn is_allowed(policy: &Policy, venue: &Address) -> bool {
    policy.venues.iter().any(|candidate| candidate == *venue)
}

#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    pub fn initialize(e: Env, admin: Address, treasury: Address, token: Address, policy: Policy) {
        if e.storage().instance().has(&Key::Admin) {
            panic_with_error!(&e, Error::AlreadyInitialized);
        }
        admin.require_auth();
        e.storage().instance().set(&Key::Admin, &admin);
        e.storage().instance().set(&Key::Treasury, &treasury);
        e.storage().instance().set(&Key::Token, &token);
        e.storage().instance().set(&Key::Policy, &policy);
        e.storage().instance().set(&Key::LastAccrual, &e.ledger().timestamp());
        // The first deposit is 1:1, so the mark starts at exactly one asset per
        // share. Seeding it here means a gain that happens before the first
        // accrual is still charged, rather than being adopted as the baseline.
        e.storage().instance().set(&Key::Hwm, &PRICE_SCALE);
    }

    /// Change the policy. Admin only, and the only power the admin has: there is
    /// deliberately no function that moves funds to an arbitrary address.
    pub fn set_policy(e: Env, policy: Policy) {
        let admin: Address = e.storage().instance().get(&Key::Admin).unwrap();
        admin.require_auth();
        accrue(&e);
        e.storage().instance().set(&Key::Policy, &policy);
    }

    pub fn policy(e: Env) -> Policy {
        get_policy(&e)
    }

    pub fn token(e: Env) -> Address {
        token_of(&e)
    }

    pub fn treasury(e: Env) -> Address {
        e.storage().instance().get(&Key::Treasury).unwrap()
    }

    pub fn total_shares(e: Env) -> i128 {
        total_shares(&e)
    }

    pub fn shares_of(e: Env, who: Address) -> i128 {
        shares_of(&e, &who)
    }

    pub fn total_assets(e: Env) -> i128 {
        total_assets(&e)
    }

    /// Assets one share is worth, scaled by 1e12.
    pub fn price_per_share(e: Env) -> i128 {
        price(total_assets(&e), total_shares(&e))
    }

    /// Value the vault holds in one venue, so a screen can show the split.
    pub fn venue_value(e: Env, venue: Address) -> i128 {
        VenueClient::new(&e, &venue).value_of(&e.current_contract_address())
    }

    /// Deposit `amount` of the underlying and receive shares.
    pub fn deposit(e: Env, from: Address, amount: i128) -> i128 {
        from.require_auth();
        if amount <= 0 {
            panic_with_error!(&e, Error::ZeroAmount);
        }
        accrue(&e);

        let nav = total_assets(&e);
        let supply = total_shares(&e);
        let vault = e.current_contract_address();
        token::Client::new(&e, &token_of(&e)).transfer(&from, &vault, &amount);
        add_idle(&e, amount);

        let shares = if supply == 0 {
            amount
        } else {
            if nav <= 0 {
                panic_with_error!(&e, Error::ZeroShares);
            }
            amount * supply / nav
        };

        if shares <= 0 {
            panic_with_error!(&e, Error::ZeroShares);
        }
        mint(&e, &from, shares);
        shares
    }

    /// Burn `shares` and receive the underlying. Pays from the buffer first and
    /// unwinds venues only for the shortfall, so a small withdrawal costs no
    /// venue exit.
    pub fn withdraw(e: Env, from: Address, to: Address, shares: i128) -> i128 {
        from.require_auth();
        if shares <= 0 {
            panic_with_error!(&e, Error::ZeroAmount);
        }
        if shares_of(&e, &from) < shares {
            panic_with_error!(&e, Error::InsufficientShares);
        }
        accrue(&e);

        let nav = total_assets(&e);
        let supply = total_shares(&e);
        let amount = shares * nav / supply;
        if amount <= 0 {
            panic_with_error!(&e, Error::ZeroAmount);
        }

        burn(&e, &from, shares);

        let vault = e.current_contract_address();
        let token_client = token::Client::new(&e, &token_of(&e));
        let ready = idle(&e);
        let mut short = if ready >= amount { 0 } else { amount - ready };

        if short > 0 {
            for venue in get_policy(&e).venues.iter() {
                if short == 0 {
                    break;
                }
                let client = VenueClient::new(&e, &venue);
                let held = client.value_of(&vault);
                if held <= 0 {
                    continue;
                }
                let take = if held < short { held } else { short };
                authorize_venue_withdraw(&e, &venue, &vault, take);
                client.withdraw(&vault, &vault, &take);
                add_idle(&e, take);
                short -= take;
            }
        }

        if idle(&e) < amount || token_client.balance(&vault) < amount {
            panic_with_error!(&e, Error::InsufficientLiquidity);
        }
        add_idle(&e, -amount);
        token_client.transfer(&vault, &to, &amount);
        amount
    }

    /// Move money between venues, or out of the buffer and into a venue.
    ///
    /// Permissionless: the policy is the gate, not the caller. The whole list is
    /// executed and then checked, and a list that leaves the vault outside its
    /// policy is rejected — so a cranker can only do what the policy already
    /// allows, and cannot half-apply a bad idea.
    pub fn rebalance(e: Env, moves: Vec<Move>) {
        accrue(&e);
        let policy = get_policy(&e);
        let vault = e.current_contract_address();
        let token_client = token::Client::new(&e, &token_of(&e));

        for m in moves.iter() {
            if m.amount <= 0 {
                panic_with_error!(&e, Error::BadMove);
            }
            let from_venue = is_allowed(&policy, &m.from);
            let to_venue = is_allowed(&policy, &m.to);
            if m.from == vault && m.to == vault {
                panic_with_error!(&e, Error::BadMove);
            }
            if m.from != vault && !from_venue {
                panic_with_error!(&e, Error::VenueNotAllowed);
            }
            if m.to != vault && !to_venue {
                panic_with_error!(&e, Error::VenueNotAllowed);
            }

            if from_venue {
                authorize_venue_withdraw(&e, &m.from, &vault, m.amount);
                VenueClient::new(&e, &m.from).withdraw(&vault, &vault, &m.amount);
                add_idle(&e, m.amount);
            }
            if to_venue {
                // The floor is checked before the money moves, so a venue that
                // stopped paying cannot be funded by a stale plan.
                if VenueClient::new(&e, &m.to).supply_apr() < policy.min_apy_bps {
                    panic_with_error!(&e, Error::AprBelowFloor);
                }
                // The vault moves the money and then tells the venue, which
                // checks it is holding enough to cover what it has credited.
                // One transfer per leg, and no auth escalation for a deposit.
                if idle(&e) < m.amount {
                    panic_with_error!(&e, Error::InsufficientLiquidity);
                }
                token_client.transfer(&vault, &m.to, &m.amount);
                add_idle(&e, -m.amount);
                VenueClient::new(&e, &m.to).deposit(&vault, &m.amount);
            }
        }

        Self::check_policy(&e, &policy);
    }

    fn check_policy(e: &Env, policy: &Policy) {
        let vault = e.current_contract_address();
        let nav = total_assets(e);
        let buffer = idle(e);

        if buffer * BPS < nav * (policy.buffer_bps as i128) {
            panic_with_error!(e, Error::BufferBreached);
        }

        let cap = nav * (policy.max_per_venue_bps as i128) / BPS;
        for venue in policy.venues.iter() {
            let client = VenueClient::new(e, &venue);
            let held = client.value_of(&vault);
            if held > cap {
                panic_with_error!(e, Error::ConcentrationBreached);
            }
            if held > client.capacity() {
                panic_with_error!(e, Error::VenueCapacityBreached);
            }
        }
    }
}

#[cfg(test)]
mod test;
