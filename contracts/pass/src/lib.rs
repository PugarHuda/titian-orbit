//! Example: a membership you pay for with PayPal. No USDC and no Titian order is involved; the contract only wants to know
//! that the club's PayPal account was paid, and asks the verifier (`contracts/verifier`) to read the proof.
//!
//! It is written as another project would write it: it knows the verifier by its address and its WASM file only.
//! Step by step: `docs/use-the-verifier.md`.
#![no_std]
use soroban_sdk::{contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address, Bytes, BytesN, Env};

/// The deployed verifier's code; the build fails if the file is not that exact code.
pub mod verifier {
    soroban_sdk::contractimport!(file = "titian_verifier.wasm", sha256 = "60bbe967bc2a534cba740dbb6e910c590a67021d209ce584a3355680ab00a52f");
}
use verifier::{Proof, Rules};

pub const PERIOD: u64 = 30 * 86_400;

/// From 101, so none can be mistaken for the verifier's own errors (1 to 5).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The proof was made for another member or another contract.
    WrongMember = 101,
    WrongPayee = 102,
    WrongCurrency = 103,
    TooLittle = 104,
    /// Paid before this club existed.
    TooOld = 105,
    AlreadyUsed = 106,
}

#[contracttype]
#[derive(Clone)]
pub struct Club {
    pub verifier: Address,
    /// Which attestors and which recipe the club trusts.
    pub rules: Rules,
    /// keccak256 of the club's PayPal address. Use an account that nothing else is paid through: this contract cannot
    /// see that another contract has already accepted the same payment.
    pub payee_hash: BytesN<32>,
    pub currency: Bytes,
    /// For one period, in the smallest unit `rules.decimals` gives (cents).
    pub price: i128,
}

#[contracttype]
enum Key {
    Club,
    Since,
    Used(BytesN<32>),
    Until(Address),
}

#[contractevent]
pub struct Joined {
    #[topic]
    pub member: Address,
    pub until: u64,
}

#[contract]
pub struct Pass;

#[contractimpl]
impl Pass {
    pub fn __constructor(env: Env, club: Club) {
        assert!(club.price > 0);
        env.storage().instance().set(&Key::Club, &club);
        env.storage().instance().set(&Key::Since, &env.ledger().timestamp());
    }

    /// What the payer must have signed into the proof: `<this contract>:<member>`.
    pub fn message(env: Env, member: Address) -> Bytes {
        let mut m = Bytes::from(env.current_contract_address().to_string());
        m.push_back(b':');
        m.append(&Bytes::from(member.to_string()));
        m
    }

    /// Adds a period to `member`'s pass for one payment. Anyone may send it: the proof says whose pass it pays for.
    pub fn join(env: Env, member: Address, proof: Proof) -> u64 {
        let club = Self::club(env.clone());
        let refuse = |e: Error| panic_with_error!(&env, e);
        // fails here if a trusted attestor did not sign it, or it was made with another recipe
        let paid = verifier::Client::new(&env, &club.verifier).read(&proof, &club.rules);

        if paid.message != Self::message(env.clone(), member.clone()) {
            refuse(Error::WrongMember);
        }
        if paid.payee_hash != club.payee_hash {
            refuse(Error::WrongPayee);
        }
        if paid.currency != club.currency {
            refuse(Error::WrongCurrency);
        }
        if paid.amount < club.price {
            refuse(Error::TooLittle);
        }
        let store = env.storage().persistent();
        if paid.paid_at < env.storage().instance().get(&Key::Since).unwrap() {
            refuse(Error::TooOld);
        }
        // an archived entry is restored before it is read, so a used payment stays used
        if store.has(&Key::Used(paid.id.clone())) {
            refuse(Error::AlreadyUsed);
        }
        store.set(&Key::Used(paid.id), &true);

        let until = Self::until(env.clone(), member.clone()).max(env.ledger().timestamp()) + PERIOD;
        store.set(&Key::Until(member.clone()), &until);
        Joined { member, until }.publish(&env);
        until
    }

    /// When `member`'s pass ends, in Unix seconds; 0 if they never had one.
    pub fn until(env: Env, member: Address) -> u64 {
        env.storage().persistent().get(&Key::Until(member)).unwrap_or(0)
    }

    pub fn club(env: Env) -> Club {
        env.storage().instance().get(&Key::Club).unwrap()
    }
}

#[cfg(test)]
mod test;
