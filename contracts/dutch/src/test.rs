use super::*;
use soroban_sdk::testutils::{Address as _, Ledger};

/// The parts of the escrow a price manager meets: who sells, who may set the premium, and the seller's floor.
#[contract]
pub struct MockEscrow;

#[contracttype]
pub struct Offer {
    pub premium_bps: i32,
    pub seller: Address,
}

#[contractimpl]
impl MockEscrow {
    pub fn __constructor(env: Env, seller: Address) {
        env.storage().instance().set(&0u32, &Offer { premium_bps: 0, seller });
    }
    pub fn set_manager(env: Env, who: Address, min: i32) {
        env.storage().instance().set(&1u32, &(who, min));
    }
    pub fn offer(env: Env, _offer_id: u64) -> Offer {
        env.storage().instance().get(&0u32).unwrap()
    }
    pub fn manage_premium(env: Env, _offer_id: u64, premium_bps: i32) {
        let (who, min): (Address, i32) = env.storage().instance().get(&1u32).unwrap();
        who.require_auth();
        assert!(premium_bps >= min);
        let mut o = Self::offer(env.clone(), 0);
        o.premium_bps = premium_bps;
        env.storage().instance().set(&0u32, &o);
    }
}

fn setup(floor: i32) -> (Env, DutchClient<'static>, MockEscrowClient<'static>) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let escrow = env.register(MockEscrow, (Address::generate(&env),));
    let dutch = env.register(Dutch, (escrow.clone(),));
    let e = MockEscrowClient::new(&env, &escrow);
    e.set_manager(&dutch, &floor);
    (env.clone(), DutchClient::new(&env, &dutch), e)
}

#[test]
fn the_premium_falls_in_a_line_and_stops_at_the_end() {
    let (env, d, e) = setup(-100);
    d.start(&0, &200, &-100, &3_000);
    assert_eq!(e.offer(&0).premium_bps, 200);
    // from here on nobody signs: anyone may tick
    env.set_auths(&[]);
    for (at, want) in [(1_009, 200), (1_010, 199), (2_500, 50), (4_000, -100), (9_000, -100)] {
        env.ledger().set_timestamp(at);
        assert_eq!(d.tick(&0), want, "at {at}");
        assert_eq!(e.offer(&0).premium_bps, want);
    }
}

#[test]
fn only_the_seller_starts_and_the_terms_must_fall() {
    let (env, d, _) = setup(-100);
    for (from, to, secs) in [(100, 100, 600), (0, 50, 600), (100, 0, 59), (100, 0, 30 * 86_400 + 1)] {
        assert_eq!(d.try_start(&0, &from, &to, &secs), Err(Ok(Error::BadTerms.into())));
    }
    assert_eq!(d.try_tick(&0), Err(Ok(Error::NoAuction.into())));
    env.set_auths(&[]);
    assert!(d.try_start(&0, &100, &0, &600).is_err());
}

#[test]
fn the_escrows_floor_wins() {
    let (env, d, e) = setup(0);
    d.start(&0, &100, &-100, &600);
    env.ledger().set_timestamp(1_600);
    assert!(d.try_tick(&0).is_err());
    assert_eq!(e.offer(&0).premium_bps, 100);
}
