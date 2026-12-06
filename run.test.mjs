// node --test action/pqdoctor/run.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { convergeArgs, convergeSummary, fails, fromRecord, outcome, parseHosts, parseJsonl, regressionsFrom, splitHosts, summary } from "./run.mjs";

test("hosts: newlines, commas, comments, duplicates", () => {
  assert.deepEqual(parseHosts("example.com\n  api.example.com:8443, ssh://git.example.com\n# staging\nexample.com\n\n"), ["example.com", "api.example.com:8443", "ssh://git.example.com"]);
});

test("exit codes and JSON become outcomes", () => {
  const pq = outcome("a.example", 0, JSON.stringify({ verdict: "pq", group: "X25519MLKEM768", headline: "Post-quantum: negotiates X25519MLKEM768", causeCode: "pq-preferred", fixes: [] }), "");
  assert.equal(pq.state, "pq");
  const no = outcome("b.example", 1, JSON.stringify({ verdict: "notPq", group: "X25519", headline: "Not post-quantum", causeCode: "no-mlkem", fixes: [{ title: "Upgrade to OpenSSL 3.5", detail: "…", snippet: "# nginx\nssl_ecdh_curve X25519MLKEM768:X25519;\n# reload" }] }), "");
  assert.deepEqual([no.state, no.cause, no.fix], ["not-pq", "no-mlkem", "Upgrade to OpenSSL 3.5: `ssl_ecdh_curve X25519MLKEM768:X25519;`"]);
  const down = outcome("c.example", 2, "", "pqdoctor: couldn't resolve c.example\n");
  assert.deepEqual([down.state, down.headline], ["unreachable", "pqdoctor: couldn't resolve c.example"]);
  assert.equal(outcome("d.example", 64, "", "").state, "unreachable");
});

test("fail-on rules", () => {
  const s = (state) => ({ state });
  assert.deepEqual(["pq", "not-pq", "unreachable"].map((x) => fails(s(x), "not-pq")), [false, true, false]);
  assert.deepEqual(["pq", "not-pq", "unreachable"].map((x) => fails(s(x), "not-pq-or-unreachable")), [false, true, true]);
  assert.deepEqual(["pq", "not-pq", "unreachable"].map((x) => fails(s(x), "never")), [false, false, false]);
});

test("scan records become summary rows with the class and library", () => {
  const rows = parseJsonl('{"host":"a.example","port":443,"verdict":"pq","cause":"pq-preferred","group":"X25519MLKEM768","headline":"Post-quantum"}\nnot json\n{"host":"b.example","port":8443,"verdict":"notPq","cause":"no-mlkem","subcause":"no-mlkem-library","library":"OpenSSL 1.1.1","headline":"Not post-quantum"}\n{"host":"c.example","port":443,"verdict":"unreachable","cause":"no-reply","headline":"No reply"}\n').map(fromRecord);
  assert.deepEqual(rows.map((r) => [r.host, r.state]), [["a.example", "pq"], ["b.example:8443", "not-pq"], ["c.example", "unreachable"]]);
  assert.equal(rows[1].fix, "the TLS library can't do ML-KEM (OpenSSL 1.1.1) — run `pqdoctor b.example:8443` for the fix");
  assert.equal(rows[0].fix, null);
});

test("hosts split into TLS and SSH; regression fail-on only fails on regressions", () => {
  assert.deepEqual(splitHosts(["a.example", "ssh://git.example", "b.example:8443"]), { tls: ["a.example", "b.example:8443"], ssh: ["ssh://git.example"] });
  assert.equal(fails({ state: "not-pq" }, "regression"), false);
  assert.deepEqual(regressionsFrom(JSON.stringify({ regressed: [{ target: "x.example:443" }], fixed: [] })), ["x.example:443"]);
  assert.deepEqual(regressionsFrom("not json"), []);
});

test("summary: a table, the fixes, and the marker for updating one comment", () => {
  const md = summary([outcome("a|b.example", 0, JSON.stringify({ group: "X25519MLKEM768", headline: "ok" }), ""), outcome("b.example", 1, JSON.stringify({ headline: "no", causeCode: "no-mlkem", fixes: [{ title: "Fix it" }] }), "")], "not-pq");
  assert.ok(md.startsWith("<!-- pqdoctor-action -->"));
  assert.match(md, /pqdoctor: 1 of 2 hosts post-quantum/);
  assert.match(md, /\| ✅ \| `a\\\|b\.example` \| X25519MLKEM768 \|/);
  assert.match(md, /- `b\.example`: Fix it/);
});

test("a mixed host (post-quantum on some connections) isn't post-quantum, and says why", () => {
  const [m] = parseJsonl('{"host":"g.example","port":443,"verdict":"mixed","cause":"no-mlkem","headline":"Mixed: post-quantum on some connections, not on others"}\n').map(fromRecord);
  assert.equal(m.state, "not-pq");
  assert.match(m.fix, /not a regression/);
  assert.equal(fails(m, "regression"), false);
  assert.equal(regressionsFrom(JSON.stringify({ regressed: [], mixed: [{ target: "g.example:443" }] })).length, 0);
});

test("converge inputs become converge check arguments", () => {
  assert.equal(convergeArgs({}), null);
  assert.deepEqual(convergeArgs({ INPUT_CONVERGE: "edge=cap.pcap\n# old\nproxy=flows.jsonl", INPUT_CONVERGE_T0: "+30", INPUT_CONVERGE_BY: "5m", INPUT_CONVERGE_AT: "99", INPUT_CONVERGE_WEIGHT: "byte", INPUT_CONVERGE_HOPS: "edge, proxy", INPUT_CONVERGE_ARGS: "--port 8443" }), ["converge", "check", "edge=cap.pcap", "proxy=flows.jsonl", "--t0", "+30", "--converge-by", "5m", "--at", "99", "--by", "byte", "--hop", "edge", "--hop", "proxy", "--port", "8443", "--json"]);
  assert.deepEqual(convergeArgs({ INPUT_CONVERGE_PROOF: "run.proof", INPUT_CONVERGE_JWKS: "jwks.json", INPUT_CONVERGE_MAX_EXPOSURE: "1MB" }), ["converge", "check", "--proof", "run.proof", "--jwks", "jwks.json", "--max-exposure", "1MB", "--json"]);
  assert.throws(() => convergeArgs({ INPUT_CONVERGE: "cap.pcap" }), /needs a rule/);
  assert.throws(() => convergeArgs({ INPUT_CONVERGE_PROOF: "run.proof", INPUT_CONVERGE_BY: "1m" }), /converge-jwks/);
});

test("the gate's JSON becomes a summary and errors", () => {
  const pass = convergeSummary(0, JSON.stringify({ pass: true, proof: { signature: true, expired: false, rederived: false, sourceMismatches: [], mismatches: [] }, checks: [{ hop: "edge", rule: "100 % by connection within 20 s", ok: true, detail: "16 s" }] }), "");
  assert.equal(pass.pass, true);
  assert.deepEqual(pass.errors, []);
  assert.match(pass.md, /pass \(1 of 1 checks\)/);
  assert.match(pass.md, /ML-DSA signature valid/);
  const miss = convergeSummary(1, JSON.stringify({ pass: false, proof: null, checks: [{ hop: "edge", rule: "at most 500.0 kB classical after T₀", ok: false, detail: "757.0 kB" }] }), "");
  assert.equal(miss.pass, false);
  assert.deepEqual(miss.errors, ["edge: at most 500.0 kB classical after T₀ — 757.0 kB"]);
  const forged = convergeSummary(1, JSON.stringify({ pass: false, proof: { signature: false, problem: "changed after signing", expired: false, sourceMismatches: [], mismatches: [] }, checks: [{ hop: "edge", rule: "r", ok: true, detail: "d" }] }), "");
  assert.equal(forged.pass, false);
  assert.match(forged.md, /signature INVALID \(changed after signing\)/);
  const broken = convergeSummary(64, "", "pqdoctor: unknown command converge\n");
  assert.equal(broken.pass, false);
  assert.match(broken.errors[0], /unknown command converge/);
});
