extern crate std;

use super::*;
use soroban_sdk::{contract, contractimpl, symbol_short, testutils::Address as _, token::StellarAssetClient, IntoVal, Symbol, Val, Vec};

/// Records the burn and pulls the USDC like the real TokenMessengerMinter.
#[contract]
pub struct MockTmm;

#[contractimpl]
impl MockTmm {
    #[allow(clippy::too_many_arguments)]
    pub fn deposit_for_burn_with_hook(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
        hook_data: Bytes,
    ) {
        caller.require_auth();
        let me = env.current_contract_address();
        token::Client::new(&env, &burn_token).transfer_from(&me, &caller, &me, &amount);
        assert_eq!(destination_caller, BytesN::from_array(&env, &[0; 32]));
        env.storage().instance().set(&symbol_short!("burn"), &(amount, destination_domain, mint_recipient, max_fee, min_finality_threshold, hook_data));
    }
    pub fn last(env: Env) -> (i128, u32, BytesN<32>, i128, u32, Bytes) {
        env.storage().instance().get(&symbol_short!("burn")).unwrap()
    }
}

/// The escrow's `pay_out`, as in titian-ramp v1.4.
#[contract]
pub struct MockEscrow;

#[contractimpl]
impl MockEscrow {
    pub fn settle(env: Env, usdc: Address, hook: Address, intent_id: u64, recipient: Address, net: i128) {
        let t = token::Client::new(&env, &usdc);
        let me = env.current_contract_address();
        let exp = env.ledger().sequence() + 1;
        t.approve(&me, &hook, &net, &exp);
        let args: Vec<Val> = Vec::from_array(&env, [intent_id.into_val(&env), recipient.into_val(&env), net.into_val(&env)]);
        let ok = matches!(env.try_invoke_contract::<Val, soroban_sdk::Error>(&hook, &Symbol::new(&env, "on_settle"), args), Ok(Ok(_)));
        let left = t.allowance(&me, &hook);
        t.approve(&me, &hook, &0, &exp);
        if left > 0 {
            t.transfer(&me, &recipient, &left);
        }
        env.storage().instance().set(&symbol_short!("ok"), &ok);
    }
    pub fn ok(env: Env) -> bool {
        env.storage().instance().get(&symbol_short!("ok")).unwrap()
    }
}

struct T {
    env: Env,
    hook: CctpHookClient<'static>,
    tmm: MockTmmClient<'static>,
    escrow: MockEscrowClient<'static>,
    usdc: token::Client<'static>,
    admin: Address,
    buyer: Address,
}

const NET: i128 = 10_000_005; // 1.0000005 USDC: the last digit cannot cross CCTP

fn setup() -> T {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let buyer = Address::generate(&env);
    let usdc = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let tmm = env.register(MockTmm, ());
    let escrow = env.register(MockEscrow, ());
    StellarAssetClient::new(&env, &usdc).mint(&escrow, &NET);
    let hook = env.register(CctpHook, (admin.clone(), escrow.clone(), tmm.clone(), usdc.clone()));
    T {
        hook: CctpHookClient::new(&env, &hook),
        tmm: MockTmmClient::new(&env, &tmm),
        escrow: MockEscrowClient::new(&env, &escrow),
        usdc: token::Client::new(&env, &usdc),
        env,
        admin,
        buyer,
    }
}

fn evm(env: &Env) -> BytesN<32> {
    let mut b = [0u8; 32];
    b[12..].copy_from_slice(&[0xab; 20]);
    BytesN::from_array(env, &b)
}

fn settle(t: &T, intent_id: u64) {
    t.escrow.settle(&t.usdc.address, &t.hook.address, &intent_id, &t.buyer, &NET);
}

#[test]
fn settlement_burns_to_the_buyers_evm_address_and_the_dust_stays_on_stellar() {
    let t = setup();
    t.hook.set_destination(&7, &t.buyer, &6, &evm(&t.env), &600_000);
    assert_eq!(t.env.auths()[0].0, t.buyer, "the buyer signs their destination");
    // from here on no mocked signatures: the escrow -> hook -> TMM chain must authorize itself
    t.env.set_auths(&[]);
    settle(&t, 7);
    assert!(t.escrow.ok());
    let mut magic = [0u8; 32];
    magic[..12].copy_from_slice(b"cctp-forward");
    assert_eq!(t.tmm.last(), (10_000_000, 6, evm(&t.env), 600_000, 2000, Bytes::from_array(&t.env, &magic)));
    assert_eq!(t.usdc.balance(&t.tmm.address), 10_000_000);
    assert_eq!(t.usdc.balance(&t.buyer), 5, "the 7th-decimal dust goes to the buyer");
    assert_eq!(t.usdc.balance(&t.hook.address), 0);
    assert_eq!(t.usdc.allowance(&t.hook.address, &t.tmm.address), 0);
    assert_eq!(t.hook.destination(&7, &t.buyer), None, "used once");
}

#[test]
fn without_a_destination_the_buyer_gets_everything_on_stellar() {
    let t = setup();
    // another buyer's choice for the same order id does not count
    t.hook.set_destination(&7, &Address::generate(&t.env), &6, &evm(&t.env), &600_000);
    t.env.set_auths(&[]);
    settle(&t, 7);
    assert!(t.escrow.ok());
    assert_eq!(t.usdc.balance(&t.buyer), NET);
    assert_eq!(t.usdc.balance(&t.tmm.address), 0);
}

#[test]
fn a_fee_above_the_amount_pays_the_buyer_on_stellar() {
    let t = setup();
    t.hook.set_destination(&7, &t.buyer, &6, &evm(&t.env), &NET);
    settle(&t, 7);
    assert_eq!(t.usdc.balance(&t.buyer), NET);
}

#[test]
fn only_the_escrow_can_call_on_settle() {
    let t = setup();
    t.hook.set_destination(&7, &t.buyer, &6, &evm(&t.env), &600_000);
    t.env.set_auths(&[]);
    assert!(t.hook.try_on_settle(&7, &t.buyer, &NET).is_err());
    assert_eq!(t.hook.destination(&7, &t.buyer).unwrap().domain, 6, "untouched");
}

#[test]
fn only_the_admin_moves_the_hook_to_a_new_escrow() {
    let t = setup();
    let v15 = Address::generate(&t.env);
    t.hook.set_escrow(&v15);
    assert_eq!(t.env.auths()[0].0, t.admin);
    assert_eq!(t.hook.config().escrow, v15);
    t.env.set_auths(&[]);
    assert!(t.hook.try_set_escrow(&t.buyer).is_err());
}
