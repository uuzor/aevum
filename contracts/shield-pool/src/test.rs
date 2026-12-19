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

fn bytes32(env: &Env, value: &[u8; 32]) -> BytesN<32> {
    BytesN::from_array(env, value)
}

fn address(env: &Env, value: &str) -> Address {
    Address::from_string(&String::from_str(env, value))
}

fn denominations(env: &Env, amounts: &[i128]) -> Vec<i128> {
    let mut set = Vec::new(env);
    for amount in amounts {
        set.push_back(*amount);
    }
    set
}

fn pool_with(amounts: &[i128]) -> Fixture {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let alice = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let asset = sac.address();
    StellarAssetClient::new(&env, &asset).mint(&alice, &1_000_000_000);

    let address = env.register(ShieldPool, (admin, vk(&env), denominations(&env, amounts)));

    Fixture { env, address, asset, alice }
}

fn pool() -> Fixture {
    pool_with(&fixture::DENOMINATIONS)
}

fn deposit(f: &Fixture, commitment: &[u8; 32]) -> u32 {
    f.client()
        .deposit(&f.alice, &f.asset, &fixture::AMOUNT, &bytes32(&f.env, commitment))
}

/// Deposit the three fixture notes in one call, so the pool's root is the one the
/// proofs were made against.
fn deposit_all(f: &Fixture) {
    let mut notes = Vec::new(&f.env);
    for commitment in [
        fixture::NOTE_A_COMMITMENT,
        fixture::NOTE_B_COMMITMENT,
        fixture::NOTE_C_COMMITMENT,
    ] {
        notes.push_back(Deposit {
            commitment: bytes32(&f.env, &commitment),
            amount: fixture::AMOUNT,
        });
    }
    f.client().deposit_many(&f.alice, &f.asset, &notes);
}

fn spend(
    f: &Fixture,
    raw: &([u8; 64], [u8; 128], [u8; 64]),
    nullifier: &[u8; 32],
    recipient: &str,
    relayer: Option<&str>,
    relayer_fee: i128,
) -> Spend {
    Spend {
        proof: proof(&f.env, raw),
        root: bytes32(&f.env, &fixture::ROOT),
        nullifier_hash: bytes32(&f.env, nullifier),
        amount: fixture::AMOUNT,
        recipient: address(&f.env, recipient),
        relayer: relayer.map(|value| address(&f.env, value)),
        relayer_fee,
    }
}

fn balance(f: &Fixture, who: &Address) -> i128 {
    TokenClient::new(&f.env, &f.asset).balance(who)
}

#[test]
fn the_on_chain_tree_reproduces_the_proof_root() {
    let f = pool();
    deposit_all(&f);

    let expected = U256::from_be_bytes(&f.env, &Bytes::from_slice(&f.env, &fixture::ROOT));

    assert_eq!(f.client().root(&f.asset), expected);
    assert_eq!(f.client().next_index(&f.asset), 3);
    assert_eq!(balance(&f, &f.address), fixture::AMOUNT * 3);
}

#[test]
fn a_multi_note_deposit_takes_one_transfer() {
    let f = pool();
    let before = balance(&f, &f.alice);

    deposit_all(&f);

    assert_eq!(f.client().next_index(&f.asset), 3);
    assert_eq!(balance(&f, &f.alice), before - fixture::AMOUNT * 3);
    assert_eq!(balance(&f, &f.address), fixture::AMOUNT * 3);
}

#[test]
fn a_multi_note_deposit_rejects_a_bad_note() {
    let f = pool();
    let mut notes = Vec::new(&f.env);
    notes.push_back(Deposit {
        commitment: bytes32(&f.env, &fixture::NOTE_A_COMMITMENT),
        amount: fixture::AMOUNT,
    });
    notes.push_back(Deposit {
        commitment: bytes32(&f.env, &fixture::NOTE_B_COMMITMENT),
        amount: fixture::AMOUNT + 1,
    });

    match f.client().try_deposit_many(&f.alice, &f.asset, &notes) {
        Err(Ok(e)) => assert_eq!(e, Error::NotADenomination),
        other => panic!("expected NotADenomination, got {other:?}"),
    }
    assert_eq!(f.client().next_index(&f.asset), 0);
}

#[test]
fn a_real_proof_pays_the_recipient_and_the_relayer() {
    let f = pool();
    deposit_all(&f);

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
    assert_eq!(balance(&f, &f.address), fixture::AMOUNT * 2);
    assert!(f
        .client()
        .is_spent(&bytes32(&f.env, &fixture::NOTE_A_NULLIFIER)));
}

#[test]
fn a_nullifier_cannot_be_spent_twice() {
    let f = pool();
    deposit_all(&f);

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
    // The extra denomination is what lets the amount reach the verifier at all:
    // with the default set, `AMOUNT + 1` is rejected before the proof is checked.
    let f = pool_with(&[fixture::AMOUNT, fixture::AMOUNT + 1]);
    deposit_all(&f);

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
    let f = pool();
    deposit_all(&f);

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
    let f = pool();
    deposit_all(&f);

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

    assert_eq!(index, 3);
    assert_eq!(balance(&f, &f.address), fixture::AMOUNT * 3);

    let stored = f
        .client()
        .message(&bytes32(&f.env, &fixture::GIFT_COMMITMENT), &fixture::AMOUNT);
    assert_eq!(stored, Some(message));
}

#[test]
fn a_gift_message_is_only_readable_with_the_note() {
    let f = pool();
    deposit_all(&f);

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
    let f = pool();
    deposit_all(&f);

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
fn a_batch_settles_every_note_in_one_transaction() {
    let f = pool();
    deposit_all(&f);

    let first = address(&f.env, fixture::RECIPIENT);
    let second = address(&f.env, fixture::RECIPIENT_2);
    let relayer = address(&f.env, fixture::RELAYER);

    let mut spends = Vec::new(&f.env);
    spends.push_back(spend(
        &f,
        &fixture::NOTE_A_PROOF,
        &fixture::NOTE_A_NULLIFIER,
        fixture::RECIPIENT,
        Some(fixture::RELAYER),
        fixture::RELAYER_FEE,
    ));
    spends.push_back(spend(
        &f,
        &fixture::NOTE_C_PROOF,
        &fixture::NOTE_C_NULLIFIER,
        fixture::RECIPIENT_2,
        None,
        0,
    ));

    assert_eq!(f.client().withdraw_many(&f.asset, &spends), 2);

    assert_eq!(balance(&f, &first), fixture::AMOUNT - fixture::RELAYER_FEE);
    assert_eq!(balance(&f, &relayer), fixture::RELAYER_FEE);
    assert_eq!(balance(&f, &second), fixture::AMOUNT);
    // Only the gift note is left in the pool.
    assert_eq!(balance(&f, &f.address), fixture::AMOUNT);
    assert!(f
        .client()
        .is_spent(&bytes32(&f.env, &fixture::NOTE_A_NULLIFIER)));
    assert!(f
        .client()
        .is_spent(&bytes32(&f.env, &fixture::NOTE_C_NULLIFIER)));
}

#[test]
fn a_batch_cannot_spend_the_same_note_twice() {
    let f = pool();
    deposit_all(&f);

    // The proof is bound to its relayer and fee, so the duplicate has to carry
    // the same ones or it would fail on the proof instead of the nullifier.
    let one = spend(
        &f,
        &fixture::NOTE_A_PROOF,
        &fixture::NOTE_A_NULLIFIER,
        fixture::RECIPIENT,
        Some(fixture::RELAYER),
        fixture::RELAYER_FEE,
    );
    let mut spends = Vec::new(&f.env);
    spends.push_back(one.clone());
    spends.push_back(one);

    match f.client().try_withdraw_many(&f.asset, &spends) {
        Err(Ok(e)) => assert_eq!(e, Error::AlreadySpent),
        other => panic!("expected AlreadySpent, got {other:?}"),
    }
}

#[test]
fn a_batch_is_bounded() {
    let f = pool();
    deposit_all(&f);

    match f.client().try_withdraw_many(&f.asset, &Vec::new(&f.env)) {
        Err(Ok(e)) => assert_eq!(e, Error::BatchTooLarge),
        other => panic!("expected BatchTooLarge, got {other:?}"),
    }

    let one = spend(
        &f,
        &fixture::NOTE_A_PROOF,
        &fixture::NOTE_A_NULLIFIER,
        fixture::RECIPIENT,
        None,
        0,
    );
    let mut too_many = Vec::new(&f.env);
    for _ in 0..=MAX_BATCH {
        too_many.push_back(one.clone());
    }
    match f.client().try_withdraw_many(&f.asset, &too_many) {
        Err(Ok(e)) => assert_eq!(e, Error::BatchTooLarge),
        other => panic!("expected BatchTooLarge, got {other:?}"),
    }
}

#[test]
fn a_deposit_must_be_a_denomination() {
    let f = pool();

    match f.client().try_deposit(
        &f.alice,
        &f.asset,
        &(fixture::AMOUNT + 1),
        &bytes32(&f.env, &fixture::NOTE_A_COMMITMENT),
    ) {
        Err(Ok(e)) => assert_eq!(e, Error::NotADenomination),
        other => panic!("expected NotADenomination, got {other:?}"),
    }
}

#[test]
fn a_withdrawal_must_be_a_denomination() {
    // The proof is for `AMOUNT`, and this pool only accepts `AMOUNT * 2`. The
    // amount is rejected before the root is looked up or the pairing check is
    // paid for, so the note does not even have to exist.
    let f = pool_with(&[fixture::AMOUNT * 2]);

    match f.client().try_withdraw(
        &f.asset,
        &proof(&f.env, &fixture::NOTE_A_PROOF),
        &bytes32(&f.env, &fixture::ROOT),
        &bytes32(&f.env, &fixture::NOTE_A_NULLIFIER),
        &fixture::AMOUNT,
        &address(&f.env, fixture::RECIPIENT),
        &None,
        &0i128,
    ) {
        Err(Ok(e)) => assert_eq!(e, Error::NotADenomination),
        other => panic!("expected NotADenomination, got {other:?}"),
    }
}

#[test]
fn the_admin_can_widen_the_set() {
    let f = pool();
    assert_eq!(f.client().denominations(), denominations(&f.env, &fixture::DENOMINATIONS));

    f.client().add_denomination(&5);

    let widened = f.client().denominations();
    assert_eq!(widened.len(), 2);
    assert_eq!(widened.get(1), Some(5));

    // Adding twice is a no-op rather than an error.
    f.client().add_denomination(&5);
    assert_eq!(f.client().denominations().len(), 2);

    // And a note of the new size is now accepted.
    let index = f
        .client()
        .deposit(&f.alice, &f.asset, &5, &bytes32(&f.env, &fixture::NOTE_A_COMMITMENT));
    assert_eq!(index, 0);
}

#[test]
fn a_stranger_cannot_widen_the_set() {
    let f = pool();
    f.env.mock_auths(&[]);

    assert!(f.client().try_add_denomination(&5).is_err());
    assert_eq!(f.client().denominations().len(), 1);
}

#[test]
fn the_denomination_set_cannot_grow_past_the_cap() {
    let full: std::vec::Vec<i128> = (1..=MAX_DENOMINATIONS as i128).collect();
    let f = pool_with(&full);

    match f.client().try_add_denomination(&(MAX_DENOMINATIONS as i128 + 1)) {
        Err(Ok(e)) => assert_eq!(e, Error::TooManyDenominations),
        other => panic!("expected TooManyDenominations, got {other:?}"),
    }
}

#[test]
fn a_gift_message_has_a_ceiling() {
    let f = pool();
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
    let f = pool();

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
