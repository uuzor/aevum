use super::*;
use soroban_sdk::{
    testutils::Address as _,
    token::{StellarAssetClient, TokenClient},
    Address, Env, Vec,
};

struct Fixture {
    env: Env,
    address: Address,
    asset: Address,
    payer: Address,
    treasury: Address,
    admin: Address,
}

impl Fixture {
    fn client(&self) -> BatchPayClient<'_> {
        BatchPayClient::new(&self.env, &self.address)
    }
}

fn fixture(fee_bps: u32, max_fee_bps: u32, payer_balance: i128) -> Fixture {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let treasury = Address::generate(&env);
    let payer = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let asset = sac.address();
    StellarAssetClient::new(&env, &asset).mint(&payer, &payer_balance);

    let address = env.register(BatchPay, (admin.clone(), treasury.clone(), fee_bps, max_fee_bps));

    Fixture { env, address, asset, payer, treasury, admin }
}

fn batch(env: &Env, rows: &[(Address, i128)]) -> Vec<Payment> {
    let mut payments = Vec::new(env);
    for (to, amount) in rows {
        payments.push_back(Payment { to: to.clone(), amount: *amount });
    }
    payments
}

fn balance(f: &Fixture, who: &Address) -> i128 {
    TokenClient::new(&f.env, &f.asset).balance(who)
}

#[test]
fn pays_every_recipient_and_charges_the_fee() {
    let f = fixture(30, 200, 10_000);
    let a = Address::generate(&f.env);
    let b = Address::generate(&f.env);
    let c = Address::generate(&f.env);

    let fee = f
        .client()
        .pay(&f.payer, &f.asset, &batch(&f.env, &[(a.clone(), 100), (b.clone(), 200), (c.clone(), 300)]));

    // 600 * 30 / 10_000 = 1.8 -> 1, rounded down.
    assert_eq!(fee, 1);
    assert_eq!(balance(&f, &a), 100);
    assert_eq!(balance(&f, &b), 200);
    assert_eq!(balance(&f, &c), 300);
    assert_eq!(balance(&f, &f.treasury), 1);
    assert_eq!(balance(&f, &f.payer), 10_000 - 600 - 1);
}

#[test]
fn fee_rounds_down_and_can_be_zero() {
    let f = fixture(30, 200, 10_000);
    let a = Address::generate(&f.env);

    // 333 * 30 / 10_000 = 0.999 -> 0. A sub-stroop fee is not a fee.
    let fee = f.client().pay(&f.payer, &f.asset, &batch(&f.env, &[(a.clone(), 333)]));

    assert_eq!(fee, 0);
    assert_eq!(balance(&f, &a), 333);
    assert_eq!(balance(&f, &f.treasury), 0);
}

#[test]
fn quote_is_the_charge() {
    let f = fixture(30, 200, 10_000_000);
    let a = Address::generate(&f.env);

    for total in [1i128, 333, 600, 12_345, 999_999] {
        assert_eq!(f.client().quote(&total), f.client().quote(&total));
        let fee = f.client().pay(&f.payer, &f.asset, &batch(&f.env, &[(a.clone(), total)]));
        assert_eq!(fee, f.client().quote(&total), "quoted fee must be what is charged");
    }
}

#[test]
fn rejects_an_empty_batch() {
    let f = fixture(30, 200, 10_000);
    let payments: Vec<Payment> = Vec::new(&f.env);
    assert!(f.client().try_pay(&f.payer, &f.asset, &payments).is_err());
}

#[test]
fn rejects_a_batch_over_the_cap() {
    let f = fixture(30, 200, 1_000_000);
    let mut payments = Vec::new(&f.env);
    for _ in 0..=MAX_RECIPIENTS {
        payments.push_back(Payment { to: Address::generate(&f.env), amount: 1 });
    }
    assert!(f.client().try_pay(&f.payer, &f.asset, &payments).is_err());
}

#[test]
fn rejects_a_non_positive_amount() {
    let f = fixture(30, 200, 10_000);
    let a = Address::generate(&f.env);

    assert!(f.client().try_pay(&f.payer, &f.asset, &batch(&f.env, &[(a.clone(), 0)])).is_err());
    assert!(f.client().try_pay(&f.payer, &f.asset, &batch(&f.env, &[(a.clone(), -5)])).is_err());
}

#[test]
fn a_failed_transfer_reverts_the_whole_batch() {
    let f = fixture(30, 200, 500);
    let a = Address::generate(&f.env);
    let b = Address::generate(&f.env);

    // 400 fits, 200 does not: the second transfer fails and the first is undone.
    let result = f
        .client()
        .try_pay(&f.payer, &f.asset, &batch(&f.env, &[(a.clone(), 400), (b.clone(), 200)]));

    assert!(result.is_err());
    assert_eq!(balance(&f, &a), 0);
    assert_eq!(balance(&f, &b), 0);
    assert_eq!(balance(&f, &f.payer), 500);
}

#[test]
#[should_panic]
fn constructor_refuses_a_ceiling_above_the_hard_cap() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let treasury = Address::generate(&env);

    env.register(BatchPay, (admin.clone(), treasury.clone(), 10u32, 201u32));
}

#[test]
#[should_panic]
fn constructor_refuses_a_rate_above_its_own_ceiling() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let treasury = Address::generate(&env);

    env.register(BatchPay, (admin.clone(), treasury.clone(), 300u32, 200u32));
}

#[test]
fn the_rate_can_move_but_never_past_the_ceiling() {
    let f = fixture(30, 200, 10_000);

    f.client().set_fee_bps(&150);
    assert_eq!(f.client().fee_bps(), 150);

    assert!(f.client().try_set_fee_bps(&201).is_err());
    assert_eq!(f.client().fee_bps(), 150, "a refused change must not stick");

    // The destination never moves, whatever the rate does.
    assert_eq!(f.client().fee_destination(), f.treasury);
    assert_eq!(f.client().admin(), f.admin);
}

#[test]
fn a_zero_rate_charges_nothing() {
    let f = fixture(0, 200, 1_000);
    let a = Address::generate(&f.env);

    let fee = f.client().pay(&f.payer, &f.asset, &batch(&f.env, &[(a.clone(), 1_000)]));

    assert_eq!(fee, 0);
    assert_eq!(balance(&f, &a), 1_000);
    assert_eq!(balance(&f, &f.treasury), 0);
}
