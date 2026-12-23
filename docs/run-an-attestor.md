# Run the second attestor

Today every PayPal proof on Titian is signed by one attestor, Reclaim's. If it lied, or lost its key, the contract could not
tell. The contract can ask for two signatures from two operators ([`fulfill_multi`](v16.md)), but the second one has to be
run by someone who is not us. That could be you.

**What you run:** Reclaim's open-source attestor, one container (about 210 MB of memory in our test). It passes a buyer's
encrypted request to the bank and signs what came back. It does not see the buyer's login: those bytes are redacted.
**What you can and cannot do:** alone, your key releases nothing, since a rail needs both signatures. You can refuse to sign,
and then buyers on that rail have to wait. **Testnet only for now**, so no real money depends on you.

## Set it up

You need Docker and a domain name with HTTPS that allows WebSockets.

```
echo "PRIVATE_KEY=0x$(openssl rand -hex 32)" > attestor.env && chmod 600 attestor.env
docker run -d --name attestor --restart unless-stopped -p 127.0.0.1:8001:8001 --env-file attestor.env \
  ghcr.io/reclaimprotocol/attestor-core:99c051ac942b9874acf793fbc6bd6027e4f7fe28
docker logs attestor | grep signerAddress
```

Use this image or a newer one. The one named in Reclaim's own `prod.docker-compose.yaml` (4.0.0) failed in our test: it does
not know the post-quantum key exchange that current clients offer. Make a new key for this; never reuse a wallet's.

Then point your web server at port 8001. With [Caddy](https://caddyserver.com) that is one line:
`caddy reverse-proxy --from attestor.example.com --to 127.0.0.1:8001`

## Check it

```
cd titian-orbit/web && npm ci && npm i --no-save @reclaimprotocol/agent@0.2.17
node scripts/attestor-check.mjs wss://attestor.example.com/ws
```

It should print `ok`, the time it took, and your signer address. We ran the container and this check on 2026-12-23: a claim
was signed in 1.9 s. We have not run it behind a public domain.

## Tell us

Open an [issue](https://github.com/PugarHuda/titian-orbit/issues) with the `wss://` address and the signer address, never the
key. We then register a rail that needs both signatures (`set_provider` with `threshold: 2`), a public transaction anyone can check.
