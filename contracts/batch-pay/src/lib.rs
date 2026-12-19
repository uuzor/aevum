#![no_std]

//! Pay many recipients in one transaction, and take a cut.
//!
//! A classic Stellar payment has no fee hook: if the wallet sends 100 USDC, the
//! recipient gets 100 USDC and the operator gets nothing. This contract is the
//! hook. It pulls `total` from the payer, pays each recipient, and leaves
//! `total * fee_bps / 10_000` with the fee destination — all inside one Soroban
//! invocation, so either every payment lands or none does.
//!
//! Two invariants are deliberate:
//!
//! * The fee rounds **down**. A batch that would owe half a stroop owes nothing,
//!   and the fee on screen is never larger than the fee charged.
//! * The fee destination is fixed at construction. An operator can move the rate
//!   (up to a ceiling that cannot move), but never the money's destination — the
//!   same rule the Aquarius collector follows, for the same reason: a key that
//!   can redirect fees is a key worth stealing.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env, Vec,
};

/// One call cannot cost more than the transaction budget allows. 100 transfers
/// plus one fee transfer fits comfortably; a larger batch should be split.
pub const MAX_RECIPIENTS: u32 = 100;

/// A hard ceiling that no constructor argument can exceed, so even a compromised
/// admin key cannot set a confiscatory rate.
pub const MAX_FEE_BPS_CEILING: u32 = 200;

const BPS_DENOMINATOR: i128 = 10_000;
const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_EXTEND: u32 = 30 * DAY_IN_LEDGERS;

#[contracttype]
#[derive(Clone)]
pub struct Payment {
    pub to: Address,
    pub amount: i128,
}

#[contracttype]
pub enum DataKey {
    Admin,
    FeeDestination,
    FeeBps,
    MaxFeeBps,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    EmptyBatch = 1,
    BatchTooLarge = 2,
    InvalidAmount = 3,
    InvalidFee = 4,
    Overflow = 5,
    NotInitialized = 6,
}

#[contract]
pub struct BatchPay;

#[contractimpl]
impl BatchPay {
    pub fn __constructor(
        env: Env,
        admin: Address,
        fee_destination: Address,
        fee_bps: u32,
        max_fee_bps: u32,
    ) -> Result<(), Error> {
        if max_fee_bps > MAX_FEE_BPS_CEILING || fee_bps > max_fee_bps {
            return Err(Error::InvalidFee);
        }

        let storage = env.storage().instance();
        storage.set(&DataKey::Admin, &admin);
        storage.set(&DataKey::FeeDestination, &fee_destination);
        storage.set(&DataKey::FeeBps, &fee_bps);
        storage.set(&DataKey::MaxFeeBps, &max_fee_bps);
        storage.extend_ttl(DAY_IN_LEDGERS, INSTANCE_EXTEND);
        Ok(())
    }

    /// Pay every recipient from `from`, in one asset, and charge the fee.
    ///
    /// Returns the fee charged. The caller must have authorised `from`; the
    /// token's own authorisation is satisfied by that same grant, so the payer
    /// signs once for the whole batch.
    pub fn pay(
        env: Env,
        from: Address,
        asset: Address,
        payments: Vec<Payment>,
    ) -> Result<i128, Error> {
        from.require_auth();
        Self::bump(&env);

        let count = payments.len();
        if count == 0 {
            return Err(Error::EmptyBatch);
        }
        if count > MAX_RECIPIENTS {
            return Err(Error::BatchTooLarge);
        }

        let mut total: i128 = 0;
        for payment in payments.iter() {
            if payment.amount <= 0 {
                return Err(Error::InvalidAmount);
            }
            total = total.checked_add(payment.amount).ok_or(Error::Overflow)?;
        }

        let fee = Self::fee_on(&env, total)?;
        let token = token::Client::new(&env, &asset);

        for payment in payments.iter() {
            token.transfer(&from, &payment.to, &payment.amount);
        }

        if fee > 0 {
            let destination: Address = env
                .storage()
                .instance()
                .get(&DataKey::FeeDestination)
                .ok_or(Error::NotInitialized)?;
            token.transfer(&from, &destination, &fee);
        }

        env.events()
            .publish((symbol_short!("batch"), from), (asset, total, fee, count));
        Ok(fee)
    }

    /// The fee `pay` would charge on `total`, for a client to show before it
    /// asks for a signature. Same rounding, so the quote is exact.
    pub fn quote(env: Env, total: i128) -> Result<i128, Error> {
        Self::fee_on(&env, total)
    }

    /// Move the rate. Cannot exceed the ceiling fixed at construction.
    pub fn set_fee_bps(env: Env, fee_bps: u32) -> Result<(), Error> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();
        Self::bump(&env);

        let max: u32 = env
            .storage()
            .instance()
            .get(&DataKey::MaxFeeBps)
            .ok_or(Error::NotInitialized)?;
        if fee_bps > max {
            return Err(Error::InvalidFee);
        }

        env.storage().instance().set(&DataKey::FeeBps, &fee_bps);
        env.events()
            .publish((symbol_short!("fee_bps"), admin), (fee_bps, max));
        Ok(())
    }

    pub fn fee_bps(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::FeeBps)
            .unwrap_or(0)
    }

    pub fn max_fee_bps(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::MaxFeeBps)
            .unwrap_or(0)
    }

    pub fn fee_destination(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::FeeDestination)
            .ok_or(Error::NotInitialized)
    }

    pub fn admin(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)
    }

    fn fee_on(env: &Env, total: i128) -> Result<i128, Error> {
        if total < 0 {
            return Err(Error::InvalidAmount);
        }
        let bps: u32 = env
            .storage()
            .instance()
            .get(&DataKey::FeeBps)
            .ok_or(Error::NotInitialized)?;
        if bps == 0 || total == 0 {
            return Ok(0);
        }
        let scaled = total.checked_mul(bps as i128).ok_or(Error::Overflow)?;
        Ok(scaled / BPS_DENOMINATOR)
    }

    fn bump(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(DAY_IN_LEDGERS, INSTANCE_EXTEND);
    }
}

#[cfg(test)]
mod test;
