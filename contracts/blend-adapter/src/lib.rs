//! A venue adapter for Blend v2 pools, and the only place Blend's ABI appears.
//!
//! The vault knows five questions — deposit, withdraw, value_of, capacity,
//! supply_apr — and this contract answers them by talking to a real pool. One
//! adapter therefore covers every Blend pool and every fork of one (YieldBlox,
//! Precept, the Etherfuse pool), which is why the venue list can grow without
//! the vault changing.
//!
//! Two things it does that are easy to get wrong:
//!
//! **Positions are tracked per depositor, in bTokens.** The pool only knows the
//! adapter; `pos[who]` is what makes `value_of(who)` possible. Every position
//! change is read back from the pool rather than computed from the amount
//! requested, so a rounding difference in Blend's own math cannot desynchronise
//! the adapter's books from the pool's.
//!
//! **The adapter authorises the pool's transfer.** Blend's `submit` moves tokens
//! with `token.transfer(spender, pool, amount)`, and the spender is this
//! contract, which sits earlier in the call stack — so the transfer only
//! succeeds if the adapter pre-authorises that exact sub-invocation.
//!
//! Tested against the live testnet pool `CCEBVDYM…` with a real XLM reserve; see
//! `npm run vault:smoke`.

#![no_std]

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractimpl, contracttype, symbol_short, vec, Address,
    Env, IntoVal, Map, Vec,
};

const SCALE_7: i128 = 10_000_000;
const SCALE_12: i128 = 1_000_000_000_000;
const BPS: i128 = 10_000;
const SUPPLY: u32 = 0;
const WITHDRAW: u32 = 1;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotInitialized = 1,
    AlreadyInitialized = 2,
    ZeroAmount = 3,
    InsufficientPosition = 4,
    ReserveDisabled = 5,
}

/// Blend's request type, verbatim.
#[contracttype]
#[derive(Clone, Debug)]
pub struct Request {
    pub request_type: u32,
    pub address: Address,
    pub amount: i128,
}

/// Blend's reserve configuration, verbatim. Field names and types must match the
/// pool's `#[contracttype]` exactly or decoding fails at the boundary.
#[contracttype]
#[derive(Clone, Debug)]
pub struct ReserveConfig {
    pub index: u32,
    pub decimals: u32,
    pub c_factor: u32,
    pub l_factor: u32,
    pub util: u32,
    pub max_util: u32,
    pub r_base: u32,
    pub r_one: u32,
    pub r_two: u32,
    pub r_three: u32,
    pub reactivity: u32,
    pub supply_cap: i128,
    pub enabled: bool,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct ReserveData {
    pub d_rate: i128,
    pub b_rate: i128,
    pub ir_mod: i128,
    pub b_supply: i128,
    pub d_supply: i128,
    pub backstop_credit: i128,
    pub last_time: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Reserve {
    pub asset: Address,
    pub config: ReserveConfig,
    pub data: ReserveData,
    pub scalar: i128,
}

/// Blend keeps a user's position as three maps, not one: a supply request lands
/// in `supply`, and a supply made collateral lands in `collateral`. Both are
/// bTokens and both count towards what this adapter holds.
#[contracttype]
#[derive(Clone, Debug)]
pub struct Positions {
    pub liabilities: Map<u32, i128>,
    pub collateral: Map<u32, i128>,
    pub supply: Map<u32, i128>,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct PoolConfig {
    pub bstop_rate: u32,
    pub max_positions: u32,
    pub min_collateral: i128,
    pub oracle: Address,
    pub status: u32,
}

#[contractclient(name = "PoolClient")]
pub trait Pool {
    fn submit(
        env: Env,
        from: Address,
        spender: Address,
        to: Address,
        requests: Vec<Request>,
    ) -> Positions;
    fn get_reserve(env: Env, asset: Address) -> Reserve;
    fn get_positions(env: Env, address: Address) -> Positions;
    fn get_config(env: Env) -> PoolConfig;
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Pool,
    Asset,
    Index,
    /// Share of the pool's free liquidity this adapter may occupy, in bps.
    LiquidityBps,
    /// bTokens held on behalf of one depositor.
    Pos(Address),
}

fn pool(e: &Env) -> Address {
    e.storage().instance().get(&Key::Pool).unwrap()
}

fn asset(e: &Env) -> Address {
    e.storage().instance().get(&Key::Asset).unwrap()
}

fn index(e: &Env) -> u32 {
    e.storage().instance().get(&Key::Index).unwrap()
}

fn reserve(e: &Env) -> Reserve {
    PoolClient::new(e, &pool(e)).get_reserve(&asset(e))
}

/// bTokens this adapter holds in the pool right now, straight from the pool.
fn held(e: &Env) -> i128 {
    let positions = PoolClient::new(e, &pool(e)).get_positions(&e.current_contract_address());
    positions.supply.get(index(e)).unwrap_or(0)
        + positions.collateral.get(index(e)).unwrap_or(0)
}

fn position(e: &Env, who: &Address) -> i128 {
    e.storage()
        .persistent()
        .get(&Key::Pos(who.clone()))
        .unwrap_or(0)
}

fn put_position(e: &Env, who: &Address, amount: i128) {
    let key = Key::Pos(who.clone());
    e.storage().persistent().set(&key, &amount);
    e.storage().persistent().extend_ttl(&key, 172_800, 518_400);
}

fn utilisation(data: &ReserveData) -> i128 {
    let supplied = data.b_supply * data.b_rate / SCALE_12;
    let borrowed = data.d_supply * data.d_rate / SCALE_12;
    if supplied <= 0 || borrowed <= 0 {
        return 0;
    }
    if borrowed >= supplied {
        return SCALE_7;
    }
    borrowed * SCALE_7 / supplied
}

/// Blend's three-segment curve, then the supplier's share of it. Same arithmetic
/// as `web/src/aevum/yield/rate.ts`; both are checked against the same vector.
fn supply_apr_of(config: &ReserveConfig, data: &ReserveData, backstop_rate: u32) -> i128 {
    let util = utilisation(data);
    let target = config.util as i128;
    if target <= 0 {
        return 0;
    }
    let kink = 9_500_000i128;
    let mut rate = if util <= target {
        util * SCALE_7 / target * (config.r_one as i128) / SCALE_7 + config.r_base as i128
    } else if util <= kink {
        (util - target) * SCALE_7 / (kink - target) * (config.r_two as i128) / SCALE_7
            + config.r_one as i128
            + config.r_base as i128
    } else {
        (util - kink) * SCALE_7 / (SCALE_7 - kink) * (config.r_three as i128) / SCALE_7
            + data.ir_mod * ((config.r_two + config.r_one + config.r_base) as i128) / SCALE_7
    };
    if util <= kink {
        rate = rate * data.ir_mod / SCALE_7;
    }
    let earned = rate * util / SCALE_7;
    // `bstop_rate` is 7-decimal scaled (2_000_000 = 20%), not basis points.
    earned * (SCALE_7 - backstop_rate as i128) / SCALE_7
}

#[contract]
pub struct BlendAdapter;

#[contractimpl]
impl BlendAdapter {
    pub fn initialize(e: Env, pool: Address, asset: Address, liquidity_bps: u32) {
        if e.storage().instance().has(&Key::Pool) {
            soroban_sdk::panic_with_error!(&e, Error::AlreadyInitialized);
        }
        let r = PoolClient::new(&e, &pool).get_reserve(&asset);
        if !r.config.enabled {
            soroban_sdk::panic_with_error!(&e, Error::ReserveDisabled);
        }
        e.storage().instance().set(&Key::Pool, &pool);
        e.storage().instance().set(&Key::Asset, &asset);
        e.storage().instance().set(&Key::Index, &r.config.index);
        e.storage()
            .instance()
            .set(&Key::LiquidityBps, &liquidity_bps);
    }

    /// Credit `from` for `amount`, which the caller has already transferred here,
    /// and supply it to the pool.
    pub fn deposit(e: Env, from: Address, amount: i128) {
        if amount <= 0 {
            soroban_sdk::panic_with_error!(&e, Error::ZeroAmount);
        }
        let adapter = e.current_contract_address();
        let before = held(&e);

        // The pool will call `transfer(adapter → pool)` from inside `submit`, and
        // this contract is earlier in the call stack, so it has to say yes first.
        e.authorize_as_current_contract(vec![
            &e,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: asset(&e),
                    fn_name: symbol_short!("transfer"),
                    args: (adapter.clone(), pool(&e), amount).into_val(&e),
                },
                sub_invocations: vec![&e],
            }),
        ]);

        let client = PoolClient::new(&e, &pool(&e));
        client.submit(
            &adapter,
            &adapter,
            &adapter,
            &Vec::from_array(
                &e,
                [Request {
                    request_type: SUPPLY,
                    address: asset(&e),
                    amount,
                }],
            ),
        );

        // Read the result back rather than assuming the request's amount is what
        // the pool minted: Blend rounds, and the books must follow the pool.
        let minted = held(&e) - before;
        if minted <= 0 {
            soroban_sdk::panic_with_error!(&e, Error::ZeroAmount);
        }
        put_position(&e, &from, position(&e, &from) + minted);
    }

    /// Pay `amount` of underlying to `to`, burning the bTokens that back it.
    pub fn withdraw(e: Env, who: Address, to: Address, amount: i128) {
        who.require_auth();
        if amount <= 0 {
            soroban_sdk::panic_with_error!(&e, Error::ZeroAmount);
        }
        let adapter = e.current_contract_address();
        let before = held(&e);

        PoolClient::new(&e, &pool(&e)).submit(
            &adapter,
            &adapter,
            &to,
            &Vec::from_array(
                &e,
                [Request {
                    request_type: WITHDRAW,
                    address: asset(&e),
                    amount,
                }],
            ),
        );

        let burned = before - held(&e);
        if burned <= 0 {
            soroban_sdk::panic_with_error!(&e, Error::ZeroAmount);
        }
        let owned = position(&e, &who);
        if owned < burned {
            soroban_sdk::panic_with_error!(&e, Error::InsufficientPosition);
        }
        put_position(&e, &who, owned - burned);
    }

    /// What `who`'s position is worth in underlying, at the pool's current rate.
    pub fn value_of(e: Env, who: Address) -> i128 {
        let tokens = position(&e, &who);
        if tokens <= 0 {
            return 0;
        }
        tokens * reserve(&e).data.b_rate / SCALE_12
    }

    /// The most this adapter may hold: a share of what the pool can actually pay
    /// out today, so the vault never becomes the reason the pool is illiquid.
    pub fn capacity(e: Env) -> i128 {
        let r = reserve(&e);
        let supplied = r.data.b_supply * r.data.b_rate / SCALE_12;
        let borrowed = r.data.d_supply * r.data.d_rate / SCALE_12;
        let free = if supplied > borrowed {
            supplied - borrowed
        } else {
            0
        };
        let bps: u32 = e
            .storage()
            .instance()
            .get(&Key::LiquidityBps)
            .unwrap_or(5_000);
        free * (bps as i128) / BPS
    }

    pub fn supply_apr(e: Env) -> u32 {
        let r = reserve(&e);
        let backstop = PoolClient::new(&e, &pool(&e)).get_config().bstop_rate;
        supply_apr_of(&r.config, &r.data, backstop) as u32
    }

    pub fn position_of(e: Env, who: Address) -> i128 {
        position(&e, &who)
    }

    /// (b_rate, b_supply, d_supply, utilisation) for whoever is watching.
    pub fn reserve_snapshot(e: Env) -> (i128, i128, i128, i128) {
        let r = reserve(&e);
        let util = utilisation(&r.data);
        (r.data.b_rate, r.data.b_supply, r.data.d_supply, util)
    }
}

#[cfg(test)]
mod test {
    use super::*;

    fn config() -> ReserveConfig {
        ReserveConfig {
            index: 0,
            decimals: 7,
            c_factor: 9_000_000,
            l_factor: 9_000_000,
            util: 8_000_000,
            max_util: 9_500_000,
            r_base: 300_000,
            r_one: 400_000,
            r_two: 1_200_000,
            r_three: 50_000_000,
            reactivity: 50,
            supply_cap: 0,
            enabled: true,
        }
    }

    fn data(d_supply: i128) -> ReserveData {
        ReserveData {
            d_rate: SCALE_12,
            b_rate: SCALE_12,
            ir_mod: SCALE_7,
            b_supply: 100_000 * SCALE_7,
            d_supply,
            backstop_credit: 0,
            last_time: 0,
        }
    }

    #[test]
    fn apr_matches_the_typescript_model() {
        // 50% utilisation against an 80% target: 5.5% borrow, 2.2% supply after
        // a 20% backstop cut — the same vector the JS engine asserts.
        assert_eq!(
            supply_apr_of(&config(), &data(50_000 * SCALE_7), 2_000_000),
            220_000
        );
    }

    #[test]
    fn no_borrowers_means_no_yield() {
        assert_eq!(supply_apr_of(&config(), &data(0), 2_000_000), 0);
    }

    #[test]
    fn utilisation_is_capped_at_one() {
        assert_eq!(utilisation(&data(1_000_000 * SCALE_7)), SCALE_7);
    }
}
