//! Groth16 verification over BN254, using the host's pairing primitives.
//!
//! The shape follows the Stellar `groth16_verifier` example: fold the public
//! inputs into `vk_x` with `IC`, then check one pairing product
//! `e(-A, B) * e(alpha, beta) * e(vk_x, gamma) * e(C, delta) == 1`.
//!
//! The verifying key is fixed when the pool is constructed, so a proof can only
//! ever be checked against the circuit this pool was deployed for.

use soroban_sdk::{
    contracttype,
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    vec, Env, Vec,
};

#[contracttype]
#[derive(Clone)]
pub struct VerificationKey {
    pub alpha: Bn254G1Affine,
    pub beta: Bn254G2Affine,
    pub gamma: Bn254G2Affine,
    pub delta: Bn254G2Affine,
    pub ic: Vec<Bn254G1Affine>,
}

#[contracttype]
#[derive(Clone)]
pub struct Proof {
    pub a: Bn254G1Affine,
    pub b: Bn254G2Affine,
    pub c: Bn254G1Affine,
}

pub fn verify(
    env: &Env,
    vk: &VerificationKey,
    proof: &Proof,
    public_inputs: &Vec<Bn254Fr>,
) -> bool {
    if public_inputs.len() + 1 != vk.ic.len() {
        return false;
    }

    let bn = env.crypto().bn254();
    let mut vk_x = vk.ic.get(0).unwrap();
    for (signal, point) in public_inputs.iter().zip(vk.ic.iter().skip(1)) {
        let term = bn.g1_mul(&point, &signal);
        vk_x = bn.g1_add(&vk_x, &term);
    }

    let lhs = vec![
        env,
        -proof.a.clone(),
        vk.alpha.clone(),
        vk_x,
        proof.c.clone(),
    ];
    let rhs = vec![
        env,
        proof.b.clone(),
        vk.beta.clone(),
        vk.gamma.clone(),
        vk.delta.clone(),
    ];

    bn.pairing_check(lhs, rhs)
}
