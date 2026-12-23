//! Asks the live escrow what it thinks of a payment proof. Meant for simulation only: nobody signs, nothing is sent.
//!
//! The escrow checks a proof against an open order, and an old proof belongs to an old order. `ask` opens an order and
//! offers the proof to it in one call, so anyone can put a real PayPal proof in front of the real contract with no keys
//! and without holding a seller's USDC. The escrow checks the attestor's signature first, then the recipe that read the
//! payment page, then the order number, so its error says how far the proof got.
#![no_std]
use soroban_sdk::{contract, contractimpl, panic_with_error, vec, Address, Env, Error, IntoVal, InvokeError, Symbol, Val, Vec};

#[contract]
pub struct Probe;

#[contractimpl]
impl Probe {
    /// Returns the escrow's error number for `proof`, or 0 if it would release the USDC. `buyer` is the offer's gate.
    /// Undoes nothing: sent for real, it needs `buyer`'s signature and leaves an ordinary order.
    pub fn ask(env: Env, escrow: Address, buyer: Address, offer_id: u64, amount: i128, proof: Val) -> u32 {
        buyer.require_auth();
        let none: Option<u32> = None;
        let order: Vec<Val> = vec![&env, buyer.to_val(), buyer.to_val(), offer_id.into_val(&env), amount.into_val(&env), none.into_val(&env), none.into_val(&env)];
        let id: u64 = env.invoke_contract(&escrow, &Symbol::new(&env, "signal_intent"), order);
        match env.try_invoke_contract::<(), Error>(&escrow, &Symbol::new(&env, "fulfill"), vec![&env, id.into_val(&env), proof]) {
            Ok(_) => 0,
            Err(Ok(e)) if e.is_type(soroban_sdk::xdr::ScErrorType::Contract) => e.get_code(),
            Err(Err(InvokeError::Contract(n))) => n,
            // a trap is not a verdict
            Err(_) => panic_with_error!(&env, Error::from_contract_error(1)),
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::Address as _, Bytes, BytesN};

    /// The escrow's two entry points: refuses with the number the "proof" carries, and only for the order just opened.
    #[contract]
    struct Escrow;
    #[contractimpl]
    impl Escrow {
        pub fn signal_intent(env: Env, caller: Address, recipient: Address, offer_id: u64, amount: i128, sep24_ref: Option<BytesN<32>>, onward: Option<Bytes>) -> u64 {
            caller.require_auth();
            assert!(caller == recipient && offer_id == 2 && amount == 10_000_000 && sep24_ref.is_none() && onward.is_none());
            env.storage().instance().set(&0u32, &7u64);
            7
        }
        pub fn fulfill(env: Env, intent_id: u64, p: u32) {
            assert_eq!(env.storage().instance().get(&0u32), Some(intent_id));
            if p == 99 { panic!("trap") }
            if p > 0 { panic_with_error!(&env, Error::from_contract_error(p)) }
        }
    }

    #[test]
    fn reports_the_escrows_own_verdict() {
        let env = Env::default();
        env.mock_all_auths();
        let (escrow, probe) = (env.register(Escrow, ()), env.register(Probe, ()));
        let c = ProbeClient::new(&env, &probe);
        let who = Address::generate(&env);
        for code in [0u32, 11, 13] {
            assert_eq!(c.ask(&escrow, &who, &2, &10_000_000, &code.into_val(&env)), code);
        }
        assert!(c.try_ask(&escrow, &who, &2, &10_000_000, &99u32.into_val(&env)).is_err(), "a crash is not an answer");
    }
}
