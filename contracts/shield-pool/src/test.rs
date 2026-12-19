use super::*;
use crate::fixture;
use crate::verifier::{Proof, VerificationKey};
use soroban_sdk::{
    crypto::bn254::{Bn254G1Affine, Bn254G2Affine},
    testutils::Address as _,
    token::{StellarAssetClient, TokenClient},
    Address, Bytes, BytesN, Env, String, Vec,
};

struct Fixture {
    env: Env,
    address: Address,
    asset: Address,
    alice: Address,
}

impl Fixture {
    fn client(&self) -> ShieldPoolClient<'_> {
        ShieldPoolClient::new(&self.env, &self.address)
    }
}

fn g1(env: &Env, bytes: &[u8; 64]) -> Bn254G1Affine {
    Bn254G1Affine::from_bytes(BytesN::from_array(env, bytes))
}

fn g2(env: &Env, bytes: &[u8; 128]) -> Bn254G2Affine {
    Bn254G2Affine::from_bytes(BytesN::from_array(env, bytes))
}

fn vk(env: &Env) -> VerificationKey {
    let mut ic = Vec::new(env);
    for point in fixture::VK_IC.iter() {
        ic.push_back(g1(env, point));
    }
    VerificationKey {
        alpha: g1(env, &fixture::VK_ALPHA),
        beta: g2(env, &fixture::VK_BETA),
        gamma: g2(env, &fixture::VK_GAMMA),
        delta: g2(env, &fixture::VK_DELTA),
        ic,
    }
}

fn proof(env: &Env, raw: &([u8; 64], [u8; 128], [u8; 64])) -> Proof {
    Proof { a: g1(env, &raw.0), b: g2(env, &raw.1), c: g1(env, &raw.2) }
}

fn fixture() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let alice = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let asset = sac.address();
    StellarAssetClient::new(&env, &asset).mint(&alice, &1_000_000_000);

    let address = env.register(ShieldPool, (admin, vk(&env)));

    Fixture { env, address, asset, alice }
}

fn address(env: &Env, value: &str) -> Address {
    Address::from_string(&String::from_str(env, value))
}

fn bytes32(env: &Env, value: &[u8; 32]) -> BytesN<32> {
    BytesN::from_array(env, value)
}

fn balance(f: &Fixture, who: &Address) -> i128 {
    TokenClient::new(&f.env, &f.asset).balance(who)
}

/// Deposit both fixture notes so the pool's root is the one the proofs were made
/// against.
fn deposit_both(f: &Fixture) {
    f.client().deposit(
        &f.alice,
        &f.asset,
        &fixture::AMOUNT,
        &bytes32(&f.env, &fixture::NOTE_A_COMMITMENT),
    );
    f.client().deposit(
        &f.alice,
        &f.asset,
        &fixture::AMOUNT,
        &bytes32(&f.env, &fixture::NOTE_B_COMMITMENT),
    );
}

#[test]
fn the_on_chain_tree_reproduces_the_proof_root() {
    let f = fixture();
    deposit_both(&f);

    let root = f.client().root(&f.asset);
    let expected = U256::from_be_bytes(
        &f.env,
        &Bytes::from_slice(&f.env, &fixture::ROOT),
    );

    assert_eq!(root, expected);
    assert_eq!(f.client().next_index(&f.asset), 2);
    assert_eq!(balance(&f, &f.address), fixture::AMOUNT * 2);
}

#[test]
fn a_real_proof_pays_the_recipient_and_the_relayer() {
    let f = fixture();
    deposit_both(&f);

    let recipient = address(&f.env, fixture::RECIPIENT);
    let relayer = address(&f.env, fixture::RELAYER);

    f.client().withdraw(
        &f.asset,
        &proof(&f.env, &fixture::NOTE_A_PROOF),
        &bytes32(&f.env, &fixture::ROOT),
        &bytes32(&f.env, &fixture::NOTE_A_NULLIFIER),
        &fixture::AMOUNT,
        &recipient,
        &Some(relayer.clone()),
        &fixture::RELAYER_FEE,
    );

    assert_eq!(balance(&f, &recipient), fixture::AMOUNT - fixture::RELAYER_FEE);
    assert_eq!(balance(&f, &relayer), fixture::RELAYER_FEE);
    assert_eq!(balance(&f, &f.address), fixture::AMOUNT);
    assert!(f
        .client()
        .is_spent(&bytes32(&f.env, &fixture::NOTE_A_NULLIFIER)));
}

#[test]
fn a_nullifier_cannot_be_spent_twice() {
    let f = fixture();
    deposit_both(&f);

    let recipient = address(&f.env, fixture::RECIPIENT);
    let relayer = address(&f.env, fixture::RELAYER);
    let spend = |env: &Env| {
        ShieldPoolClient::new(env, &f.address).withdraw(
            &f.asset,
            &proof(env, &fixture::NOTE_A_PROOF),
            &bytes32(env, &fixture::ROOT),
            &bytes32(env, &fixture::NOTE_A_NULLIFIER),
            &fixture::AMOUNT,
            &recipient,
            &Some(relayer.clone()),
            &fixture::RELAYER_FEE,
        )
    };

    spend(&f.env);

    match f.client().try_withdraw(
        &f.asset,
        &proof(&f.env, &fixture::NOTE_A_PROOF),
        &bytes32(&f.env, &fixture::ROOT),
        &bytes32(&f.env, &fixture::NOTE_A_NULLIFIER),
        &fixture::AMOUNT,
        &recipient,
        &Some(relayer),
        &fixture::RELAYER_FEE,
    ) {
        Err(Ok(e)) => assert_eq!(e, Error::AlreadySpent),
        other => panic!("expected AlreadySpent, got {other:?}"),
    }
}

#[test]
fn changing_the_amount_breaks_the_proof() {
    let f = fixture();
    deposit_both(&f);

    match f.client().try_withdraw(
        &f.asset,
        &proof(&f.env, &fixture::NOTE_A_PROOF),
        &bytes32(&f.env, &fixture::ROOT),
        &bytes32(&f.env, &fixture::NOTE_A_NULLIFIER),
        &(fixture::AMOUNT + 1),
        &address(&f.env, fixture::RECIPIENT),
        &None,
        &0i128,
    ) {
        Err(Ok(e)) => assert_eq!(e, Error::InvalidProof),
        other => panic!("expected InvalidProof, got {other:?}"),
    }
}

#[test]
fn a_copied_proof_cannot_be_redirected() {
    let f = fixture();
    deposit_both(&f);

    // Same proof, different recipient: the recipient is a public input, so the
    // verification equation no longer holds.
    let thief = Address::generate(&f.env);
    match f.client().try_withdraw(
        &f.asset,
        &proof(&f.env, &fixture::NOTE_A_PROOF),
        &bytes32(&f.env, &fixture::ROOT),
        &bytes32(&f.env, &fixture::NOTE_A_NULLIFIER),
        &fixture::AMOUNT,
        &thief,
        &None,
        &0i128,
    ) {
        Err(Ok(e)) => assert_eq!(e, Error::InvalidProof),
        other => panic!("expected InvalidProof, got {other:?}"),
    }
}

#[test]
fn a_note_minted_from_a_note_carries_its_message() {
    let f = fixture();
    deposit_both(&f);

    let message = Bytes::from_slice(&f.env, fixture::MESSAGE);
    let index = f.client().gift_note(
        &f.asset,
        &proof(&f.env, &fixture::NOTE_B_PROOF),
        &bytes32(&f.env, &fixture::ROOT),
        &bytes32(&f.env, &fixture::NOTE_B_NULLIFIER),
        &fixture::AMOUNT,
        &bytes32(&f.env, &fixture::GIFT_COMMITMENT),
        &message,
    );

    assert_eq!(index, 2);
    assert_eq!(balance(&f, &f.address), fixture::AMOUNT * 2);

    let stored = f
        .client()
        .message(&bytes32(&f.env, &fixture::GIFT_COMMITMENT), &fixture::AMOUNT);
    assert_eq!(stored, Some(message));
}

#[test]
fn a_gift_message_is_only_readable_with_the_note() {
    let f = fixture();
    deposit_both(&f);

    f.client().deposit_gift(
        &f.alice,
        &f.asset,
        &fixture::AMOUNT,
        &bytes32(&f.env, &fixture::GIFT_COMMITMENT),
        &Bytes::from_slice(&f.env, fixture::MESSAGE),
    );

    assert_eq!(
        f.client()
            .message(&bytes32(&f.env, &fixture::GIFT_COMMITMENT), &fixture::AMOUNT),
        Some(Bytes::from_slice(&f.env, fixture::MESSAGE))
    );
    assert_eq!(
        f.client()
            .message(&bytes32(&f.env, &fixture::NOTE_A_COMMITMENT), &fixture::AMOUNT),
        None
    );
}

#[test]
fn the_gift_proof_is_bound_to_its_new_commitment() {
    let f = fixture();
    deposit_both(&f);

    // The gift proof was made with `newCommitment = GIFT_COMMITMENT`. Presenting
    // it as a plain withdrawal (newCommitment = 0, recipient set) must fail.
    match f.client().try_withdraw(
        &f.asset,
        &proof(&f.env, &fixture::NOTE_B_PROOF),
        &bytes32(&f.env, &fixture::ROOT),
        &bytes32(&f.env, &fixture::NOTE_B_NULLIFIER),
        &fixture::AMOUNT,
        &address(&f.env, fixture::RECIPIENT),
        &None,
        &0i128,
    ) {
        Err(Ok(e)) => assert_eq!(e, Error::InvalidProof),
        other => panic!("expected InvalidProof, got {other:?}"),
    }
}

#[test]
fn a_gift_message_has_a_ceiling() {
    let f = fixture();
    let long = Bytes::from_slice(&f.env, &[b'x'; (MAX_MESSAGE_BYTES + 1) as usize]);

    match f.client().try_deposit_gift(
        &f.alice,
        &f.asset,
        &fixture::AMOUNT,
        &bytes32(&f.env, &fixture::NOTE_A_COMMITMENT),
        &long,
    ) {
        Err(Ok(e)) => assert_eq!(e, Error::MessageTooLong),
        other => panic!("expected MessageTooLong, got {other:?}"),
    }
}

#[test]
fn deposits_must_be_positive() {
    let f = fixture();

    for amount in [0i128, -1] {
        match f.client().try_deposit(
            &f.alice,
            &f.asset,
            &amount,
            &bytes32(&f.env, &fixture::NOTE_A_COMMITMENT),
        ) {
            Err(Ok(e)) => assert_eq!(e, Error::InvalidAmount),
            other => panic!("expected InvalidAmount, got {other:?}"),
        }
    }
}

