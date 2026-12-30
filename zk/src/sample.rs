//! The PayPal (sandbox) payment that settled order 38, as Reclaim's attestor signed it.
pub fn paypal() -> (Vec<u8>, String, String, String) {
    let j: serde_json::Value = serde_json::from_str(include_str!("../../docs/paypal-proof-38.json")).unwrap();
    let s = |k: &str| j["claim"][k].as_str().unwrap().to_string();
    let c: serde_json::Value = serde_json::from_str(&s("context")).unwrap();
    let p = |k: &str| c["extractedParameters"][k].as_str().unwrap().to_string();
    (format!("{}\n{}\n{}", s("provider"), s("parameters"), s("context")).into_bytes(), p("payee"), p("paymentId"), s("identifier"))
}

/// A made-up claim whose payee and payment id fall in one 136-byte block, and nowhere else.
pub fn small() -> (Vec<u8>, String, String) {
    let (p, i) = ("seller@titian.example", "PAY-7Q2X9K4M1Z8B6T3R");
    let head = "http\n{\"method\":\"GET\",\"url\":\"https://bank.titian.demo/api/transfers/latest\",\"pad\":\"................................\"}";
    let t = format!("{head}\n{{\"contextMessage\":\"38\",\"extractedParameters\":{{\"amount\":\"2\",\"payee\":\"{p}\",\"paymentId\":\"{i}\"}},\"providerHash\":\"0x{}\"}}", "ab".repeat(32));
    (t.into_bytes(), p.into(), i.into())
}
