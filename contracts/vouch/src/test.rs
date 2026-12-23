extern crate std;

use super::*;
use soroban_sdk::{testutils::{Address as _, Ledger as _}, token::StellarAssetClient};

#[contract]
struct MockEscrow;
#[contractimpl]
impl MockEscrow {
    pub fn reputation(env: Env, seller: Address) -> Reputation {
        Reputation { lost: env.storage().persistent().get(&seller).unwrap_or(0), ..Default::default() }
    }
    pub fn rule_against(env: Env, seller: Address) {
        let n: u32 = env.storage().persistent().get(&seller).unwrap_or(0);
        env.storage().persistent().set(&seller, &(n + 1));
    }
}

struct T { env: Env, c: VouchClient<'static>, escrow: MockEscrowClient<'static>, usdc: token::Client<'static>, seller: Address, a: Address, b: Address }
const U: i128 = 10_000_000;

fn setup() -> T {
    let env = Env::default();
    env.mock_all_auths();
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
    let escrow = env.register(MockEscrow, ());
    let id = env.register(Vouch, (escrow.clone(), sac.clone()));
    let [seller, a, b] = [(); 3].map(|_| Address::generate(&env));
    for who in [&seller, &a, &b] {
        StellarAssetClient::new(&env, &sac).mint(who, &(1_000 * U));
    }
    T { c: VouchClient::new(&env, &id), escrow: MockEscrowClient::new(&env, &escrow), usdc: token::Client::new(&env, &sac), env, seller, a, b }
}
impl T {
    fn held(&self) -> i128 { self.usdc.balance(&self.c.address) }
    fn wait(&self) { self.env.ledger().with_mut(|l| l.timestamp += NOTICE) }
}

#[test]
fn a_ruling_burns_a_quarter_and_pays_nobody() {
    let t = setup();
    t.c.back(&t.a, &t.seller, &(100 * U));
    t.escrow.rule_against(&t.seller);
    assert_eq!(t.c.backing(&t.seller), 75 * U, "shown before anyone calls slash");
    let others = t.usdc.balance(&t.seller) + t.usdc.balance(&t.b);
    assert_eq!(t.c.slash(&t.seller), 75 * U);
    assert_eq!((t.c.slash(&t.seller), t.held()), (75 * U, 75 * U), "one ruling costs once");
    assert_eq!(t.usdc.balance(&t.seller) + t.usdc.balance(&t.b), others);
}

#[test]
fn a_late_backer_does_not_pay_for_an_earlier_ruling() {
    let t = setup();
    t.escrow.rule_against(&t.seller); // before any backer
    t.c.back(&t.a, &t.seller, &(100 * U));
    assert_eq!(t.c.backing(&t.seller), 100 * U);
    t.escrow.rule_against(&t.seller); // not burned yet when b joins
    t.c.back(&t.b, &t.seller, &(75 * U));
    assert_eq!((t.c.stake(&t.a, &t.seller).0, t.c.stake(&t.b, &t.seller).0, t.held()), (75 * U, 75 * U, 150 * U));
}

#[test]
fn leaving_takes_notice_and_the_stake_stays_at_risk() {
    let t = setup();
    t.c.back(&t.a, &t.seller, &(100 * U));
    assert_eq!(t.c.try_leave(&t.a, &t.seller), Err(Ok(Error::TooEarly.into())));
    t.c.notice(&t.a, &t.seller);
    assert_eq!(t.c.try_leave(&t.a, &t.seller), Err(Ok(Error::TooEarly.into())));
    t.escrow.rule_against(&t.seller);
    t.wait();
    assert_eq!(t.c.leave(&t.a, &t.seller), 75 * U);
    assert_eq!((t.held(), t.c.try_leave(&t.a, &t.seller)), (0, Err(Ok(Error::NoStake.into()))));
    // the emptied pool starts again
    t.c.back(&t.b, &t.seller, &(10 * U));
    assert_eq!(t.c.stake(&t.b, &t.seller).0, 10 * U);
}

#[test]
fn rewards_are_shared_by_stake() {
    let t = setup();
    assert_eq!(t.c.try_reward(&t.seller, &t.seller, &U), Err(Ok(Error::NoBackers.into())));
    t.c.back(&t.a, &t.seller, &(30 * U));
    t.c.back(&t.b, &t.seller, &(10 * U));
    t.c.reward(&t.seller, &t.seller, &(4 * U));
    assert_eq!((t.c.stake(&t.a, &t.seller).0, t.c.stake(&t.b, &t.seller).0), (33 * U, 11 * U));
    assert_eq!(t.c.try_back(&t.a, &t.seller, &(U - 1)), Err(Ok(Error::BadAmount.into())));
}

#[test]
fn it_always_holds_what_it_owes() {
    let t = setup();
    let mut x: u64 = 42;
    let mut r = |n: u64| { x = x.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407); (x >> 33) % n };
    for _ in 0..150 {
        let who = if r(2) == 0 { &t.a } else { &t.b };
        match r(6) {
            0 | 1 => { let _ = t.c.try_back(who, &t.seller, &(U + r(90_000_000) as i128)); }
            2 => { let _ = t.c.try_reward(&t.seller, &t.seller, &(1 + r(9_999_999) as i128)); }
            3 => { let _ = t.c.try_notice(who, &t.seller); t.wait(); }
            4 => { let _ = t.c.try_leave(who, &t.seller); }
            _ => t.escrow.rule_against(&t.seller),
        }
        t.c.slash(&t.seller);
        let owed = t.c.stake(&t.a, &t.seller).0 + t.c.stake(&t.b, &t.seller).0;
        assert_eq!(t.c.backing(&t.seller), t.held());
        assert!(owed <= t.held() && t.held() - owed <= 2, "owed {owed}, held {}", t.held());
    }
}
