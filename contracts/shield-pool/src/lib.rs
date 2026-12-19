#![no_std]

//! A shielded pool: value goes in from one address and comes out to another,
//! with nothing in the contract's state that names both.
//!
//! The spend is a Groth16 proof over BN254 (see `verifier.rs`). A withdrawal
//! publishes a nullifier and a Merkle root — never the note's preimage — so a
//! deposit and the withdrawal that spends it cannot be matched by hashing
//! calldata, which is exactly what a hash-reveal pool leaks.
//!
//! Three things ride on the same circuit, because they are the same problem:
//!
//! * **Private payment.** Deposit a note, hand the secret to the recipient, and
//!   they withdraw to an address of their choosing. The two transactions share
//!   no field.
//! * **Private gift.** The same deposit, plus a message. The message is public —
//!   the recipient has to be able to read it — but the sender is not: a gift is
//!   a note with no owner, and the claim proves membership without revealing
//!   who put it there.
//! * **Gift from a note.** Spend one note to mint another with a message, so a
//!   sender who already holds value in the pool never touches their wallet in
//!   the gift transaction.
//!
//! # The statement the circuit proves
//!
//! Given public `(root, nullifierHash, amount, recipient, relayer, relayerFee,
//! newCommitment)` the prover knows `(secret, salt, commitment, path)` with:
//!
//! * `commitment = Poseidon(secret, salt)`
//! * `leaf = Poseidon(commitment, amount)` is in the tree at `root`
//! * `nullifierHash = Poseidon(secret)`
//!
//! The contract checks the proof, that `root` is one of this asset's last 30
//! roots, and that `nullifierHash` has never been spent. The recipient, relayer,
//! fee and new commitment are public inputs, so they are bound to the proof:
//! changing any of them to redirect a pending withdrawal invalidates it.
//!
//! # What is still public
//!
//! Amounts, assets, timing, and the fact that *a* withdrawal happened. The pool
//! hides who paid whom; it does not hide that money moved. Deposit amounts are
//! bound to the leaf by the contract itself, so a note cannot claim to be worth
//! more than was paid in — that is why the leaf is hashed on-chain at deposit
//! rather than accepted from the client.

mod merkle;
mod verifier;

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, crypto::bn254::Bn254Fr, symbol_short,
    token, xdr::ToXdr, Address, Bytes, BytesN, Env, U256, Vec,
};

use verifier::{Proof, VerificationKey};

pub const MAX_MESSAGE_BYTES: u32 = 280;
const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_EXTEND: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_EXTEND: u32 = 90 * DAY_IN_LEDGERS;

#[contracttype]
pub enum DataKey {
    Admin,
    Vk,
    NextIndex(Address),
    Root(Address),
    Filled(Address, u32),
    Roots(Address),
    Message(Bytes),
    Nullifier(BytesN<32>),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    InvalidProof = 2,
    UnknownRoot = 3,
    AlreadySpent = 4,
    PoolFull = 5,
    MessageTooLong = 6,
    InvalidRelayerFee = 7,
    NotInitialized = 8,
}

#[contract]
pub struct ShieldPool;

#[contractimpl]
impl ShieldPool {
    pub fn __constructor(env: Env, admin: Address, vk: VerificationKey) {
        let storage = env.storage().instance();
        storage.set(&DataKey::Admin, &admin);
        storage.set(&DataKey::Vk, &vk);
        storage.extend_ttl(DAY_IN_LEDGERS, INSTANCE_EXTEND);
    }

    /// Move `amount` of `asset` into the pool against `commitment`.
    ///
    /// The commitment is `Poseidon(secret, salt)`, computed by the client. The
    /// contract hashes it with the amount into the leaf, so the note is bound to
    /// what was actually paid in even though the contract never learns the
    /// secret.
    pub fn deposit(
        env: Env,
        from: Address,
        asset: Address,
        amount: i128,
        commitment: BytesN<32>,
    ) -> Result<u32, Error> {
        let (leaf, index) = Self::fund(&env, &from, &asset, amount, &commitment)?;
        env.events()
            .publish((symbol_short!("deposit"), index), (leaf, asset, amount));
        Ok(index)
    }

    /// Deposit a note nobody owns, with a message.
    ///
    /// The message is stored and emitted in the clear: the claimer has to be
    /// able to read it, and anyone may. What the chain does not learn is who
    /// will claim the note, or who sent it if it was minted from another note.
    pub fn deposit_gift(
        env: Env,
        from: Address,
        asset: Address,
        amount: i128,
        commitment: BytesN<32>,
        message: Bytes,
    ) -> Result<u32, Error> {
        if message.len() > MAX_MESSAGE_BYTES {
            return Err(Error::MessageTooLong);
        }
        let (leaf, index) = Self::fund(&env, &from, &asset, amount, &commitment)?;
        Self::store_message(&env, &leaf, &message);
        env.events().publish(
            (symbol_short!("gift"), index),
            (leaf, asset, amount, message),
        );
        Ok(index)
    }

    /// Spend a note and pay `recipient`, with `relayer_fee` of it to `relayer`.
    ///
    /// Anyone may submit this. The proof is bound to the recipient and the fee,
    /// so a relayer can pay the Soroban fee on the recipient's behalf and be
    /// reimbursed, without being able to redirect a stroop.
    pub fn withdraw(
        env: Env,
        asset: Address,
        proof: Proof,
        root: BytesN<32>,
        nullifier_hash: BytesN<32>,
        amount: i128,
        recipient: Address,
        relayer: Option<Address>,
        relayer_fee: i128,
    ) -> Result<(), Error> {
        let relayer_field = match &relayer {
            Some(address) => Self::address_field(&env, address),
            None => U256::from_u32(&env, 0),
        };
        Self::spend(
            &env,
            &asset,
            &proof,
            &root,
            &nullifier_hash,
            amount,
            Self::address_field(&env, &recipient),
            relayer_field,
            relayer_fee,
            U256::from_u32(&env, 0),
        )?;

        Self::pay_out(&env, &asset, amount, &recipient, &relayer, relayer_fee)?;
        env.events().publish(
            (symbol_short!("withdraw"), recipient),
            (asset, amount, relayer_fee),
        );
        Ok(())
    }

    /// Spend one note to mint another with a message, without moving anything.
    ///
    /// This is the private gifting path: the value never leaves the pool, so the
    /// transaction that creates the gift carries no address of the sender's.
    pub fn gift_note(
        env: Env,
        asset: Address,
        proof: Proof,
        root: BytesN<32>,
        nullifier_hash: BytesN<32>,
        amount: i128,
        new_commitment: BytesN<32>,
        message: Bytes,
    ) -> Result<u32, Error> {
        if message.len() > MAX_MESSAGE_BYTES {
            return Err(Error::MessageTooLong);
        }
        let new_commitment_field = Self::field(&env, &new_commitment);
        Self::spend(
            &env,
            &asset,
            &proof,
            &root,
            &nullifier_hash,
            amount,
            U256::from_u32(&env, 0),
            U256::from_u32(&env, 0),
            0,
            new_commitment_field.clone(),
        )?;

        let leaf = merkle::hash_pair(
            &env,
            &new_commitment_field,
            &U256::from_u128(&env, amount as u128),
        );
        let index = merkle::insert(&env, &asset, &leaf)?;
        Self::store_message(&env, &leaf.to_be_bytes(), &message);
        env.events().publish(
            (symbol_short!("gift"), index),
            (leaf, asset, amount, message),
        );
        Ok(index)
    }

    pub fn root(env: Env, asset: Address) -> U256 {
        env.storage()
            .instance()
            .get(&DataKey::Root(asset.clone()))
            .unwrap_or_else(|| merkle::empty_root(&env))
    }

    pub fn next_index(env: Env, asset: Address) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::NextIndex(asset))
            .unwrap_or(0)
    }

    pub fn is_spent(env: Env, nullifier_hash: BytesN<32>) -> bool {
        env.storage()
            .persistent()
            .has(&DataKey::Nullifier(nullifier_hash))
    }

    /// The message that came with a gift, for whoever holds the note.
    ///
    /// The leaf is derived from the commitment and the amount, so only someone
    /// who already knows the note can ask, and asking reveals nothing.
    pub fn message(env: Env, commitment: BytesN<32>, amount: i128) -> Option<Bytes> {
        let leaf = merkle::hash_pair(
            &env,
            &Self::field(&env, &commitment),
            &U256::from_u128(&env, amount as u128),
        );
        env.storage()
            .persistent()
            .get(&DataKey::Message(leaf.to_be_bytes()))
    }

    pub fn admin(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)
    }

    fn fund(
        env: &Env,
        from: &Address,
        asset: &Address,
        amount: i128,
        commitment: &BytesN<32>,
    ) -> Result<(Bytes, u32), Error> {
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        from.require_auth();
        Self::bump(env);

        let leaf = merkle::hash_pair(
            env,
            &Self::field(env, commitment),
            &U256::from_u128(env, amount as u128),
        );
        let index = merkle::insert(env, asset, &leaf)?;
        token::Client::new(env, asset).transfer(from, &env.current_contract_address(), &amount);
        Ok((leaf.to_be_bytes(), index))
    }

    /// Verify a spend proof, check the root, and burn the nullifier.
    #[allow(clippy::too_many_arguments)]
    fn spend(
        env: &Env,
        asset: &Address,
        proof: &Proof,
        root: &BytesN<32>,
        nullifier_hash: &BytesN<32>,
        amount: i128,
        recipient: U256,
        relayer: U256,
        relayer_fee: i128,
        new_commitment: U256,
    ) -> Result<(), Error> {
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        Self::bump(env);

        let nullifier = DataKey::Nullifier(nullifier_hash.clone());
        if env.storage().persistent().has(&nullifier) {
            return Err(Error::AlreadySpent);
        }

        let vk: VerificationKey = env
            .storage()
            .instance()
            .get(&DataKey::Vk)
            .ok_or(Error::NotInitialized)?;

        let mut inputs = Vec::new(env);
        inputs.push_back(Bn254Fr::from_u256(Self::field(env, root)));
        inputs.push_back(Bn254Fr::from_u256(Self::field(env, nullifier_hash)));
        inputs.push_back(Bn254Fr::from_u256(U256::from_u128(&env, amount as u128)));
        inputs.push_back(Bn254Fr::from_u256(recipient));
        inputs.push_back(Bn254Fr::from_u256(relayer));
        inputs.push_back(Bn254Fr::from_u256(U256::from_u128(&env, relayer_fee as u128)));
        inputs.push_back(Bn254Fr::from_u256(new_commitment));

        if !verifier::verify(env, &vk, proof, &inputs) {
            return Err(Error::InvalidProof);
        }
        if !merkle::is_known_root(env, asset, &Self::field(env, root)) {
            return Err(Error::UnknownRoot);
        }

        env.storage().persistent().set(&nullifier, &true);
        env.storage()
            .persistent()
            .extend_ttl(&nullifier, DAY_IN_LEDGERS, PERSISTENT_EXTEND);
        Ok(())
    }

    fn pay_out(
        env: &Env,
        asset: &Address,
        amount: i128,
        recipient: &Address,
        relayer: &Option<Address>,
        relayer_fee: i128,
    ) -> Result<(), Error> {
        if relayer_fee < 0 || relayer_fee >= amount {
            return Err(Error::InvalidRelayerFee);
        }
        if relayer.is_none() && relayer_fee != 0 {
            return Err(Error::InvalidRelayerFee);
        }

        let token = token::Client::new(env, asset);
        let contract = env.current_contract_address();
        if relayer_fee > 0 {
            let payee = relayer.clone().ok_or(Error::InvalidRelayerFee)?;
            token.transfer(&contract, &payee, &relayer_fee);
        }
        token.transfer(&contract, recipient, &(amount - relayer_fee));
        Ok(())
    }

    fn store_message(env: &Env, leaf: &Bytes, message: &Bytes) {
        let key = DataKey::Message(leaf.clone());
        env.storage().persistent().set(&key, message);
        env.storage()
            .persistent()
            .extend_ttl(&key, DAY_IN_LEDGERS, PERSISTENT_EXTEND);
    }

    fn field(env: &Env, bytes: &BytesN<32>) -> U256 {
        U256::from_be_bytes(env, &Bytes::from_slice(env, &bytes.to_array()))
    }

    /// An address as a field element: `sha256(ScVal XDR)` with the top byte
    /// cleared, so the value is always below the BN254 scalar modulus.
    fn address_field(env: &Env, address: &Address) -> U256 {
        let digest = env.crypto().sha256(&address.to_xdr(env));
        let mut bytes = digest.to_array();
        bytes[0] = 0;
        U256::from_be_bytes(env, &Bytes::from_slice(env, &bytes))
    }

    fn bump(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(DAY_IN_LEDGERS, INSTANCE_EXTEND);
    }
}

#[cfg(test)]
extern crate std;

#[cfg(test)]
mod fixture;
#[cfg(test)]
mod test;
