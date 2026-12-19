//! An append-only Poseidon Merkle tree, one per asset.
//!
//! Poseidon, not SHA-256, because the same tree has to be recomputed inside a
//! zk circuit: a SHA-256 path is tens of thousands of constraints per level,
//! Poseidon is a few hundred. The host has a Poseidon permutation, and
//! `soroban-poseidon`'s `poseidon_hash::<3>` is the same `Poseidon(2)` that
//! circomlib compiles, which is what makes the on-chain leaf and the circuit's
//! leaf the same number.
//!
//! Depth 20 gives 1,048,576 notes per asset. The last 30 roots are kept so a
//! proof generated in the browser is not invalidated by a deposit that lands
//! while the user is signing.

use soroban_sdk::{crypto::bn254::Bn254Fr, Address, Env, U256, Vec};
use soroban_poseidon::poseidon_hash;

use crate::{DataKey, Error};

pub const DEPTH: u32 = 20;
pub const MAX_ROOTS: u32 = 30;

pub fn hash_pair(env: &Env, left: &U256, right: &U256) -> U256 {
    poseidon_hash::<3, Bn254Fr>(env, &Vec::from_array(env, [left.clone(), right.clone()]))
}

pub fn empty_root(env: &Env) -> U256 {
    let mut node = U256::from_u32(env, 0);
    for _ in 0..DEPTH {
        node = hash_pair(env, &node, &node);
    }
    node
}

pub fn insert(env: &Env, asset: &Address, leaf: &U256) -> Result<u32, Error> {
    let storage = env.storage().instance();
    let index: u32 = storage
        .get(&DataKey::NextIndex(asset.clone()))
        .unwrap_or(0);
    if index >= 1u32 << DEPTH {
        return Err(Error::PoolFull);
    }

    let mut node = leaf.clone();
    let mut zero = U256::from_u32(env, 0);
    for level in 0..DEPTH {
        let key = DataKey::Filled(asset.clone(), level);
        if (index >> level) & 1 == 0 {
            storage.set(&key, &node);
            node = hash_pair(env, &node, &zero);
        } else {
            let left: U256 = storage.get(&key).unwrap_or_else(|| zero.clone());
            node = hash_pair(env, &left, &node);
        }
        zero = hash_pair(env, &zero, &zero);
    }

    storage.set(&DataKey::NextIndex(asset.clone()), &(index + 1));
    storage.set(&DataKey::Root(asset.clone()), &node);

    let mut roots: Vec<U256> = storage
        .get(&DataKey::Roots(asset.clone()))
        .unwrap_or(Vec::new(env));
    roots.push_back(node);
    if roots.len() > MAX_ROOTS {
        roots.remove(0);
    }
    storage.set(&DataKey::Roots(asset.clone()), &roots);

    Ok(index)
}

pub fn is_known_root(env: &Env, asset: &Address, root: &U256) -> bool {
    let roots: Vec<U256> = env
        .storage()
        .instance()
        .get(&DataKey::Roots(asset.clone()))
        .unwrap_or(Vec::new(env));
    for candidate in roots.iter() {
        if &candidate == root {
            return true;
        }
    }
    false
}
