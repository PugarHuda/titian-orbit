//! Titian swap hook: "pay by bank, receive USDC and a little XLM for fees".
//!
//! A buyer whose wallet is new holds no XLM, so the USDC they bought cannot move. They name this contract as their order's
//! hook (`set_hook` on the escrow) and sign `set_swap` here. At settlement the escrow approves us and calls `on_settle`; we
//! pull only the part to swap, trade it on Soroswap and send the XLM on. The escrow pays the rest in USDC. If anything here
//! fails, a price under the buyer's minimum included, the escrow rolls us back and pays all of it in USDC.
//!
//! No admin: the escrow, the tokens and the router are fixed when it is deployed. It holds nothing between calls.
#![no_std]

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contractevent, contractimpl, contracttype, token, vec, Address, Env, IntoVal, Symbol, Vec,
};

#[cfg(test)]
mod test;

/// The two calls we make on Soroswap's router.
#[contractclient(name = "RouterClient")]
pub trait Router {
    fn router_pair_for(env: Env, token_a: Address, token_b: Address) -> Address;
    fn swap_exact_tokens_for_tokens(env: Env, amount_in: i128, amount_out_min: i128, path: Vec<Address>, to: Address, deadline: u64) -> Vec<i128>;
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Config {
    /// The only contract allowed to call `on_settle`.
    pub escrow: Address,
    pub usdc: Address,
    pub xlm: Address,
    pub router: Address,
}

/// How much of one order's USDC to swap, and the least XLM to take for it.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Swap {
    pub usdc: i128,
    pub min_xlm: i128,
}

#[contracttype]
enum Key {
    Config,
    /// Keyed by buyer too, so nobody can overwrite another buyer's choice.
    Swap(u64, Address),
}

#[contractevent]
pub struct Swapped {
    #[topic]
    pub intent_id: u64,
    #[topic]
    pub recipient: Address,
    pub usdc: i128,
    pub xlm: i128,
}

const DAY: u32 = 17_280;

#[contract]
pub struct SwapHook;

#[contractimpl]
impl SwapHook {
    pub fn __constructor(env: Env, escrow: Address, usdc: Address, xlm: Address, router: Address) {
        env.storage().instance().set(&Key::Config, &Config { escrow, usdc, xlm, router });
    }

    pub fn config(env: Env) -> Config {
        env.storage().instance().get(&Key::Config).unwrap()
    }

    /// The buyer picks how much of this order's USDC becomes XLM. Signing it again replaces the choice.
    pub fn set_swap(env: Env, intent_id: u64, buyer: Address, usdc: i128, min_xlm: i128) {
        buyer.require_auth();
        // a zero minimum would let anyone who moves the pool first take the difference
        assert!(usdc > 0 && min_xlm > 0, "both amounts must be positive");
        let k = Key::Swap(intent_id, buyer);
        env.storage().persistent().set(&k, &Swap { usdc, min_xlm });
        env.storage().persistent().extend_ttl(&k, DAY, 7 * DAY);
    }

    pub fn swap(env: Env, intent_id: u64, buyer: Address) -> Option<Swap> {
        env.storage().persistent().get(&Key::Swap(intent_id, buyer))
    }

    /// Called by the escrow at settlement, after it approved us for `amount`.
    pub fn on_settle(env: Env, intent_id: u64, recipient: Address, amount: i128) {
        let c = Self::config(env.clone());
        // passes only when the escrow itself is the caller
        c.escrow.require_auth();
        let k = Key::Swap(intent_id, recipient.clone());
        let Some(s) = env.storage().persistent().get::<_, Swap>(&k) else { return };
        env.storage().persistent().remove(&k);
        // an underpaid order can settle for less than the buyer meant to swap: they get USDC
        if s.usdc > amount {
            return;
        }
        let me = env.current_contract_address();
        token::Client::new(&env, &c.usdc).transfer_from(&me, &c.escrow, &me, &s.usdc);
        let router = RouterClient::new(&env, &c.router);
        let pair = router.router_pair_for(&c.usdc, &c.xlm);
        // the router moves our USDC to the pair: allow that one transfer, of this amount
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext { contract: c.usdc.clone(), fn_name: Symbol::new(&env, "transfer"), args: (me.clone(), pair, s.usdc).into_val(&env) },
                sub_invocations: vec![&env],
            }),
        ]);
        // Soroswap refuses a deadline that is not after this ledger
        let deadline = env.ledger().timestamp() + 1;
        let xlm = router.swap_exact_tokens_for_tokens(&s.usdc, &s.min_xlm, &vec![&env, c.usdc, c.xlm.clone()], &me, &deadline).last_unchecked();
        token::Client::new(&env, &c.xlm).transfer(&me, &recipient, &xlm);
        Swapped { intent_id, recipient, usdc: s.usdc, xlm }.publish(&env);
    }
}
