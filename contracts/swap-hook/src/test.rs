use super::*;
use soroban_sdk::{contracterror, panic_with_error, symbol_short, testutils::Address as _, token::StellarAssetClient, Val};

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum RouterError {
    TooLittle = 1,
}

/// Takes the USDC the way Soroswap does (`to` signs, the router moves its tokens to the pair) and pays 3 XLM for each.
/// The router stands in for the pair too.
#[contract]
pub struct MockRouter;

#[contractimpl]
impl MockRouter {
    pub fn router_pair_for(env: Env, _token_a: Address, _token_b: Address) -> Address {
        env.current_contract_address()
    }
    pub fn swap_exact_tokens_for_tokens(env: Env, amount_in: i128, amount_out_min: i128, path: Vec<Address>, to: Address, deadline: u64) -> Vec<i128> {
        to.require_auth();
        assert!(env.ledger().timestamp() < deadline);
        if amount_in * 3 < amount_out_min {
            panic_with_error!(&env, RouterError::TooLittle);
        }
        let me = env.current_contract_address();
        token::Client::new(&env, &path.get(0).unwrap()).transfer(&to, &me, &amount_in);
        token::Client::new(&env, &path.get(1).unwrap()).transfer(&me, &to, &(amount_in * 3));
        vec![&env, amount_in, amount_in * 3]
    }
}

/// The escrow's `pay_out`: approve, call the hook, pay what it left.
#[contract]
pub struct MockEscrow;

#[contractimpl]
impl MockEscrow {
    pub fn settle(env: Env, usdc: Address, hook: Address, recipient: Address, net: i128) {
        let (t, me, exp) = (token::Client::new(&env, &usdc), env.current_contract_address(), env.ledger().sequence() + 1);
        t.approve(&me, &hook, &net, &exp);
        let args: Vec<Val> = vec![&env, 7u64.into_val(&env), recipient.into_val(&env), net.into_val(&env)];
        let ok = matches!(env.try_invoke_contract::<Val, soroban_sdk::Error>(&hook, &Symbol::new(&env, "on_settle"), args), Ok(Ok(_)));
        let left = t.allowance(&me, &hook);
        t.approve(&me, &hook, &0, &exp);
        t.transfer(&me, &recipient, &left);
        env.storage().instance().set(&symbol_short!("ok"), &ok);
    }
    pub fn ok(env: Env) -> bool {
        env.storage().instance().get(&symbol_short!("ok")).unwrap()
    }
}

const NET: i128 = 50_000_000;

struct T {
    env: Env,
    hook: SwapHookClient<'static>,
    escrow: MockEscrowClient<'static>,
    usdc: token::Client<'static>,
    xlm: token::Client<'static>,
    buyer: Address,
}

fn setup() -> T {
    let env = Env::default();
    env.mock_all_auths();
    let (admin, buyer) = (Address::generate(&env), Address::generate(&env));
    let [usdc, xlm] = [(); 2].map(|_| env.register_stellar_asset_contract_v2(admin.clone()).address());
    let (router, escrow) = (env.register(MockRouter, ()), env.register(MockEscrow, ()));
    StellarAssetClient::new(&env, &usdc).mint(&escrow, &NET);
    StellarAssetClient::new(&env, &xlm).mint(&router, &(NET * 3));
    let hook = env.register(SwapHook, (escrow.clone(), usdc.clone(), xlm.clone(), router));
    T {
        hook: SwapHookClient::new(&env, &hook),
        escrow: MockEscrowClient::new(&env, &escrow),
        usdc: token::Client::new(&env, &usdc),
        xlm: token::Client::new(&env, &xlm),
        env,
        buyer,
    }
}

impl T {
    /// Settles with no signature mocked: what the hook and the escrow authorise themselves has to be enough.
    fn settle(&self) -> (i128, i128) {
        self.env.set_auths(&[]);
        self.escrow.settle(&self.usdc.address, &self.hook.address, &self.buyer, &NET);
        assert_eq!((self.usdc.balance(&self.hook.address), self.xlm.balance(&self.hook.address)), (0, 0), "the hook keeps nothing");
        (self.usdc.balance(&self.buyer), self.xlm.balance(&self.buyer))
    }
}

#[test]
fn a_part_becomes_xlm_and_the_rest_stays_usdc() {
    let t = setup();
    t.hook.set_swap(&7, &t.buyer, &10_000_000, &29_000_000);
    assert_eq!(t.settle(), (40_000_000, 30_000_000));
    assert!(t.escrow.ok());
    assert_eq!(t.hook.swap(&7, &t.buyer), None);
}

#[test]
fn a_price_under_the_minimum_pays_everything_in_usdc() {
    let t = setup();
    t.hook.set_swap(&7, &t.buyer, &10_000_000, &30_000_001);
    assert_eq!(t.settle(), (NET, 0));
    assert!(!t.escrow.ok());
}

#[test]
fn no_choice_or_a_part_larger_than_the_payout_pays_usdc() {
    let t = setup();
    // another account's choice for the same order counts for nothing
    t.hook.set_swap(&7, &Address::generate(&t.env), &10_000_000, &1);
    assert_eq!(t.settle(), (NET, 0));
    let t = setup();
    t.hook.set_swap(&7, &t.buyer, &(NET + 1), &1);
    assert_eq!(t.settle(), (NET, 0));
    assert!(t.escrow.ok());
}

#[test]
fn only_the_escrow_settles_and_only_the_buyer_chooses() {
    let t = setup();
    assert!(t.hook.try_set_swap(&7, &t.buyer, &1, &0).is_err());
    t.hook.set_swap(&7, &t.buyer, &10_000_000, &1);
    t.env.set_auths(&[]);
    assert!(t.hook.try_on_settle(&7, &t.buyer, &NET).is_err());
    assert!(t.hook.try_set_swap(&7, &t.buyer, &1, &1).is_err());
}
