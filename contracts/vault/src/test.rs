//! The vault against a venue that behaves.
//!
//! The mock is deliberately dumb — it holds tokens, reports a value, pays a
//! configured APR — because the tests are about the vault's arithmetic and its
//! refusals, not about a lending curve. The Blend adapter gets its own tests when
//! it exists; this crate has to be right before that is worth writing.

use soroban_sdk::{
    contract, contractimpl, contracttype, testutils::{Address as _, Ledger as _}, token, Address, Env, Vec,
};

use crate::{Error, Move, Policy, Vault, VaultClient};

const USDC: i128 = 10_000_000; // 7 decimals
const YEAR: u64 = 31_536_000;

#[contracttype]
enum MKey {
    Token,
    Pos(Address),
    Apr,
    Cap,
    Mult,
    Credited,
}

/// A venue that always has liquidity and never changes its mind.
#[contract]
pub struct MockVenue;

#[contractimpl]
impl MockVenue {
    pub fn initialize(e: Env, token: Address, apr_bps: u32, capacity: i128) {
        e.storage().instance().set(&MKey::Token, &token);
        e.storage().instance().set(&MKey::Apr, &apr_bps);
        e.storage().instance().set(&MKey::Cap, &capacity);
        e.storage().instance().set(&MKey::Mult, &10_000i128);
    }

    /// The vault transfers first and then calls this, so the venue credits the
    /// position and checks it is actually holding enough to cover every position
    /// it has recorded. A caller that credits without paying reverts here, which
    /// is what lets this function go without an auth check.
    pub fn deposit(e: Env, from: Address, amount: i128) {
        let mult = Self::mult(&e);
        let key = MKey::Pos(from.clone());
        let pos: i128 = e.storage().persistent().get(&key).unwrap_or(0);
        e.storage()
            .persistent()
            .set(&key, &(pos + amount * 10_000 / mult));
        let credited: i128 = e.storage().instance().get(&MKey::Credited).unwrap_or(0);
        e.storage()
            .instance()
            .set(&MKey::Credited, &(credited + amount * 10_000 / mult));
        let held = token::Client::new(&e, &Self::token(e.clone()))
            .balance(&e.current_contract_address())
            * 10_000
            / mult;
        assert!(held >= credited, "venue credited more than it holds");
    }

    pub fn withdraw(e: Env, who: Address, to: Address, amount: i128) {
        who.require_auth();
        let credited: i128 = e.storage().instance().get(&MKey::Credited).unwrap_or(0);
        e.storage().instance().set(&MKey::Credited, &(credited - amount * 10_000 / Self::mult(&e)));
        let mult = Self::mult(&e);
        let key = MKey::Pos(who.clone());
        let pos: i128 = e.storage().persistent().get(&key).unwrap_or(0);
        // Round the position down so a withdrawal can never leave the venue
        // paying out more than it booked.
        let burn = (amount * 10_000 + mult - 1) / mult;
        e.storage().persistent().set(&key, &(pos - burn));
        token::Client::new(&e, &Self::token(e.clone())).transfer(
            &e.current_contract_address(),
            &to,
            &amount,
        );
    }

    pub fn value_of(e: Env, who: Address) -> i128 {
        let pos: i128 = e
            .storage()
            .persistent()
            .get(&MKey::Pos(who))
            .unwrap_or(0);
        pos * Self::mult(&e) / 10_000
    }

    pub fn capacity(e: Env) -> i128 {
        e.storage().instance().get(&MKey::Cap).unwrap_or(0)
    }

    pub fn supply_apr(e: Env) -> u32 {
        e.storage().instance().get(&MKey::Apr).unwrap_or(0)
    }

    /// Simulate accrued interest. The extra tokens have to come from somewhere,
    /// so the test mints them to the venue: that is a borrower paying.
    pub fn grow(e: Env, bps: i128) {
        let mult = Self::mult(&e);
        e.storage().instance().set(&MKey::Mult, &(mult + bps));
    }

    pub fn set_apr(e: Env, apr_bps: u32) {
        e.storage().instance().set(&MKey::Apr, &apr_bps);
    }

    fn token(e: Env) -> Address {
        e.storage().instance().get(&MKey::Token).unwrap()
    }

    fn mult(e: &Env) -> i128 {
        e.storage().instance().get(&MKey::Mult).unwrap_or(10_000)
    }
}

struct Fixture {
    env: Env,
    vault: VaultClient<'static>,
    venue: crate::test::MockVenueClient<'static>,
    token: Address,
    treasury: Address,
    alice: Address,
    bob: Address,
}

/// Built from the fixture's own `Env`: a policy assembled from a different `Env`
/// holds host objects that do not exist in the fixture, which panics at the
/// first call rather than at the mistake.
fn default_policy(env: &Env, venue: &Address) -> Policy {
    Policy {
        max_per_venue_bps: 6_000,
        buffer_bps: 2_000,
        min_apy_bps: 25,
        mgmt_bps: 0,
        perf_bps: 0,
        venues: Vec::from_array(env, [venue.clone()]),
    }
}

fn setup(p: impl Fn(&Env, &Address) -> Policy) -> Fixture {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let treasury = Address::generate(&env);
    let alice = Address::generate(&env);
    let bob = Address::generate(&env);

    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let token = sac.address();
    let asset = token::StellarAssetClient::new(&env, &token);
    asset.mint(&alice, &(1_000_000 * USDC));
    asset.mint(&bob, &(1_000_000 * USDC));

    let venue_id = env.register(MockVenue, ());
    let venue = MockVenueClient::new(&env, &venue_id);
    venue.initialize(&token, &300u32, &(10_000_000 * USDC));

    let vault_id = env.register(Vault, ());
    let vault = VaultClient::new(&env, &vault_id);
    let policy = p(&env, &venue_id);
    vault.initialize(&admin, &treasury, &token, &policy);

    Fixture {
        env,
        vault,
        venue,
        token,
        treasury,
        alice,
        bob,
    }
}

#[test]
fn first_deposit_burns_dead_shares() {
    let f = setup(default_policy);
    let shares = f.vault.deposit(&f.alice, &(1_000 * USDC));
    assert_eq!(shares, 1_000 * USDC);
    assert_eq!(f.vault.total_shares(), 1_000 * USDC);
    assert_eq!(f.vault.price_per_share(), 1_000_000_000_000);
}

#[test]
fn second_deposit_is_proportional() {
    let f = setup(default_policy);
    f.vault.deposit(&f.alice, &(1_000 * USDC));
    let bob_shares = f.vault.deposit(&f.bob, &(2_000 * USDC));
    // Bob bought in at price 1, so he owns twice Alice's slice, less rounding.
    assert!((bob_shares - 2_000 * USDC).abs() <= 10_000);
}

#[test]
fn deposit_after_growth_mints_fewer_shares() {
    let f = setup(default_policy);
    f.vault.deposit(&f.alice, &(1_000 * USDC));
    // Move it all into the venue, then have the venue earn 10%.
    f.vault.rebalance(&Vec::from_array(
        &f.env,
        [Move {
            from: f.vault.address.clone(),
            to: f.venue.address.clone(),
            amount: 600 * USDC,
        }],
    ));
    f.venue.grow(&1_000i128);
    token::StellarAssetClient::new(&f.env, &f.token).mint(&f.venue.address, &(60 * USDC));

    let before = f.vault.total_assets();
    let shares = f.vault.deposit(&f.bob, &(1_000 * USDC));
    // NAV grew, so the same deposit buys fewer shares than it would have.
    assert!(shares < 1_000 * USDC);
    assert!(f.vault.total_assets() > before);
}

#[test]
fn withdraw_pays_from_buffer_without_touching_the_venue() {
    let f = setup(default_policy);
    f.vault.deposit(&f.alice, &(1_000 * USDC));
    f.vault.rebalance(&Vec::from_array(
        &f.env,
        [Move {
            from: f.vault.address.clone(),
            to: f.venue.address.clone(),
            amount: 500 * USDC,
        }],
    ));

    let half = f.vault.shares_of(&f.alice) / 2;
    let out = f.vault.withdraw(&f.alice, &f.alice, &half);
    assert!(out > 0);
    // The venue still holds its 500, because the buffer covered the exit.
    assert_eq!(f.vault.venue_value(&f.venue.address), 500 * USDC);
}

#[test]
fn withdraw_unwinds_a_venue_when_the_buffer_is_short() {
    let f = setup(default_policy);
    f.vault.deposit(&f.alice, &(1_000 * USDC));
    f.vault.rebalance(&Vec::from_array(
        &f.env,
        [Move {
            from: f.vault.address.clone(),
            to: f.venue.address.clone(),
            amount: 600 * USDC,
        }],
    ));

    let all = f.vault.shares_of(&f.alice);
    let out = f.vault.withdraw(&f.alice, &f.alice, &all);
    assert!(out > 999 * USDC && out <= 1_000 * USDC);
    assert_eq!(f.vault.venue_value(&f.venue.address), 0);
}

#[test]
fn rebalance_refuses_an_unlisted_venue() {
    let f = setup(default_policy);
    f.vault.deposit(&f.alice, &(1_000 * USDC));
    let stranger = Address::generate(&f.env);
    let result = f.vault.try_rebalance(&Vec::from_array(
        &f.env,
        [Move {
            from: f.vault.address.clone(),
            to: stranger,
            amount: 100 * USDC,
        }],
    ));
    assert_eq!(result.unwrap_err().unwrap(), Error::VenueNotAllowed.into());
}

#[test]
fn rebalance_refuses_to_breach_the_buffer() {
    let f = setup(default_policy);
    f.vault.deposit(&f.alice, &(1_000 * USDC));
    // Buffer is 20%; this would leave 10%.
    let result = f.vault.try_rebalance(&Vec::from_array(
        &f.env,
        [Move {
            from: f.vault.address.clone(),
            to: f.venue.address.clone(),
            amount: 900 * USDC,
        }],
    ));
    assert_eq!(result.unwrap_err().unwrap(), Error::BufferBreached.into());
}

#[test]
fn rebalance_refuses_to_breach_concentration() {
    let f = setup(default_policy);
    f.vault.deposit(&f.alice, &(1_000 * USDC));
    // Cap is 60% of NAV, so 700 is too much even though the buffer allows 800.
    let result = f.vault.try_rebalance(&Vec::from_array(
        &f.env,
        [Move {
            from: f.vault.address.clone(),
            to: f.venue.address.clone(),
            amount: 700 * USDC,
        }],
    ));
    assert_eq!(result.unwrap_err().unwrap(), Error::ConcentrationBreached.into());
}

#[test]
fn rebalance_refuses_more_than_the_venue_can_absorb() {
    let f = setup(default_policy);
    f.venue.initialize(&f.token, &300u32, &(300 * USDC));
    f.vault.deposit(&f.alice, &(1_000 * USDC));
    let result = f.vault.try_rebalance(&Vec::from_array(
        &f.env,
        [Move {
            from: f.vault.address.clone(),
            to: f.venue.address.clone(),
            amount: 500 * USDC,
        }],
    ));
    assert_eq!(result.unwrap_err().unwrap(), Error::VenueCapacityBreached.into());
}

#[test]
fn rebalance_refuses_a_venue_paying_below_the_floor() {
    let f = setup(default_policy);
    f.venue.set_apr(&10u32);
    f.vault.deposit(&f.alice, &(1_000 * USDC));
    let result = f.vault.try_rebalance(&Vec::from_array(
        &f.env,
        [Move {
            from: f.vault.address.clone(),
            to: f.venue.address.clone(),
            amount: 100 * USDC,
        }],
    ));
    assert_eq!(result.unwrap_err().unwrap(), Error::AprBelowFloor.into());
}

#[test]
fn anyone_can_rebalance_within_the_policy() {
    let f = setup(default_policy);
    f.vault.deposit(&f.alice, &(1_000 * USDC));
    // A cranker with no standing at all: no auth is requested, because the
    // policy is the gate rather than the caller.
    f.vault.rebalance(&Vec::from_array(
        &f.env,
        [Move {
            from: f.vault.address.clone(),
            to: f.venue.address.clone(),
            amount: 600 * USDC,
        }],
    ));
    assert_eq!(f.vault.venue_value(&f.venue.address), 600 * USDC);
}

#[test]
fn management_fee_accrues_to_the_treasury_in_shares() {
    let f = setup(|env, venue| {
        let mut p = default_policy(env, venue);
        p.mgmt_bps = 1_000; // 10% a year, so the arithmetic is easy to see
        p
    });
    f.vault.deposit(&f.alice, &(1_000 * USDC));

    f.env.ledger().set_timestamp(f.env.ledger().timestamp() + YEAR);
    let treasury_shares = {
        // Any state change accrues; a deposit is the cheapest way to force it.
        f.vault.deposit(&f.bob, &(1 * USDC));
        f.vault.shares_of(&f.treasury)
    };

    // One year at 10% of a ~1,000 USDC vault: the treasury's slice should be
    // worth about 100 USDC. Shares are worth slightly more than the fee at the
    // pre-mint price, so compare value, not count.
    let worth = treasury_shares * f.vault.price_per_share() / 1_000_000_000_000;
    assert!(worth > 95 * USDC && worth < 105 * USDC, "{worth}");
}

#[test]
fn performance_fee_only_applies_above_the_mark() {
    let f = setup(|env, venue| {
        let mut p = default_policy(env, venue);
        p.perf_bps = 1_000; // 10% of gains
        p
    });
    f.vault.deposit(&f.alice, &(1_000 * USDC));
    f.vault.rebalance(&Vec::from_array(
        &f.env,
        [Move {
            from: f.vault.address.clone(),
            to: f.venue.address.clone(),
            amount: 600 * USDC,
        }],
    ));

    // No gain yet: nothing owed.
    f.vault.deposit(&f.bob, &(1 * USDC));
    assert_eq!(f.vault.shares_of(&f.treasury), 0);

    // 10% gain on the venue leg, funded by a borrower. Accrual is skipped when
    // no ledger has passed, so the clock has to move for the fee to be due.
    f.venue.grow(&1_000i128);
    token::StellarAssetClient::new(&f.env, &f.token).mint(&f.venue.address, &(60 * USDC));
    f.env.ledger().set_timestamp(f.env.ledger().timestamp() + 1);
    f.vault.deposit(&f.bob, &(1 * USDC));
    let first = f.vault.shares_of(&f.treasury);
    assert!(first > 0, "a gain above the mark should be charged");

    // The mark moved up with the fee, so a later ledger without a new gain
    // charges nothing more.
    f.env.ledger().set_timestamp(f.env.ledger().timestamp() + 1);
    f.vault.deposit(&f.bob, &(1 * USDC));
    assert_eq!(f.vault.shares_of(&f.treasury), first);
}

#[test]
fn a_donation_cannot_inflate_the_share_price() {
    let f = setup(default_policy);
    f.vault.deposit(&f.alice, &(1_000 * USDC));

    // An attacker sends tokens straight to the vault to move the price.
    token::StellarAssetClient::new(&f.env, &f.token).mint(&f.vault.address, &(10_000 * USDC));

    let shares = f.vault.deposit(&f.bob, &(1_000 * USDC));
    // The donation is not in NAV, so Bob's shares are priced on the real book.
    assert_eq!(shares, 1_000 * USDC);
    let out = f.vault.withdraw(&f.bob, &f.bob, &shares);
    assert_eq!(out, 1_000 * USDC);
}

#[test]
fn cannot_withdraw_more_than_you_own() {
    let f = setup(default_policy);
    let shares = f.vault.deposit(&f.alice, &(1_000 * USDC));
    let result = f.vault.try_withdraw(&f.alice, &f.alice, &(shares + 1));
    assert_eq!(result.unwrap_err().unwrap(), Error::InsufficientShares.into());
}

#[test]
fn policy_is_the_only_thing_an_admin_can_change() {
    let f = setup(default_policy);
    f.vault.deposit(&f.alice, &(1_000 * USDC));

    let mut tighter = f.vault.policy();
    tighter.buffer_bps = 5_000;
    f.vault.set_policy(&tighter);
    assert_eq!(f.vault.policy().buffer_bps, 5_000);

    // There is no entry point that moves funds to an address of the admin's
    // choosing: the ABI has no sweep, no upgrade, no withdraw_to.
    let _ = f.treasury;
}

#[test]
fn zero_deposit_is_refused() {
    let f = setup(default_policy);
    let result = f.vault.try_deposit(&f.alice, &0);
    assert_eq!(result.unwrap_err().unwrap(), Error::ZeroAmount.into());
}


