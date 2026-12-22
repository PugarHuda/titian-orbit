//! The parts of Trustless Work's single- and multi-release escrow contracts Titian calls, copied from its
//! on-chain interface (`stellar contract info interface`). Field names must match: the
//! escrow is decoded by name.
use soroban_sdk::{contractclient, contracttype, Address, Env, Map, String, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TwFlags {
    pub disputed: bool,
    pub released: bool,
    pub resolved: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TwRoles {
    pub approver: Address,
    pub dispute_resolver: Address,
    pub platform: Address,
    pub receiver: Address,
    pub release_signer: Address,
    pub service_provider: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TwMilestone {
    pub approved: bool,
    pub description: String,
    pub evidence: String,
    pub status: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TwTrustline {
    pub address: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TwEscrow {
    pub amount: i128,
    pub description: String,
    pub engagement_id: String,
    pub flags: TwFlags,
    pub milestones: Vec<TwMilestone>,
    pub platform_fee: u32,
    pub receiver_memo: u32,
    pub roles: TwRoles,
    pub title: String,
    pub trustline: TwTrustline,
}

#[allow(dead_code)]
#[contractclient(name = "TwClient")]
pub trait TwEscrowApi {
    fn get_escrow(env: Env) -> TwEscrow;
    fn resolve_dispute(env: Env, dispute_resolver: Address, trustless_work_address: Address, distributions: Map<Address, i128>);
}

// ---- multi-release: each milestone has its own amount, receiver and flags ----

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TwMilestoneFlags {
    pub approved: bool,
    pub disputed: bool,
    pub released: bool,
    pub resolved: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TwMultiRoles {
    pub approver: Address,
    pub dispute_resolver: Address,
    pub platform: Address,
    pub release_signer: Address,
    pub service_provider: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TwMultiMilestone {
    pub amount: i128,
    pub description: String,
    pub evidence: String,
    pub flags: TwMilestoneFlags,
    pub receiver: Address,
    pub status: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TwMultiEscrow {
    pub description: String,
    pub engagement_id: String,
    pub milestones: Vec<TwMultiMilestone>,
    pub platform_fee: u32,
    pub receiver_memo: u32,
    pub roles: TwMultiRoles,
    pub title: String,
    pub trustline: TwTrustline,
}

#[allow(dead_code)]
#[contractclient(name = "TwMultiClient")]
pub trait TwMultiEscrowApi {
    fn get_escrow(env: Env) -> TwMultiEscrow;
    fn resolve_milestone_dispute(env: Env, dispute_resolver: Address, milestone_index: u32, trustless_work_address: Address, distributions: Map<Address, i128>);
}
