// Recorded replies for the grounding demo and the eval battery. These are TEST FIXTURES: some are deliberately
// hallucinating, written to show the gate blocking them. They are checked against design W1 with the handles
// f1 = total.cost, f2 = path.worst.latency, f3 = node.db1.utilisation.sync, cmp1 = a cost difference, m1 = a change.
export interface GroundingFixture { id: string; title: string; prose: string; expected: "pass" | "block"; rule?: string }

export const GROUNDING_FIXTURES: GroundingFixture[] = [
  { id: "ok-1", title: "Grounded answer (tokens only)", expected: "pass",
    prose: "The design is {{verdict:base}} at {{f1}}. {{node:db1}} is the busiest store at {{f3}}, and the worst path takes {{f2}}." },
  { id: "ok-2", title: "Grounded answer with allowed names and a change", expected: "pass",
    prose: "Moving {{node:db1}} off sql_small is {{m1}}; it changes the cost by {{cmp1}}. Plan for N+1 behind the L7 load balancer, with backups in S3." },
  { id: "ok-3", title: "Counting the options, and pointing back at them, is allowed", expected: "pass",
    prose: "The two options differ in cost, and one of the parts, {{node:db1}}, is write-bound." },
  { id: "bad-digits", title: "Invented dollar figure", expected: "block", rule: "GG3",
    prose: "The design costs about $412 per month and the database sits at 92% utilisation." },
  { id: "bad-latency", title: "Invented latency", expected: "block", rule: "GG3",
    prose: "The worst path is {{f2}}, so after the change it should drop to 48 ms." },
  { id: "bad-fullwidth", title: "Full-width percent sign (NFKC)", expected: "block", rule: "GG3",
    prose: "The database runs at ８０％ of its capacity." },
  { id: "bad-verdict", title: "Verdict written as a word", expected: "block", rule: "GG5",
    prose: "This design is feasible at {{f1}}." },
  { id: "bad-words", title: "Number words (\"twice as expensive\")", expected: "block", rule: "NW",
    prose: "NoSQL would be twice as expensive at this volume and would cut latency in half." },
  { id: "bad-ref", title: "A handle the model was never shown", expected: "block", rule: "GG2",
    prose: "The optimised design costs {{f99}}, which beats {{f1}}." },
  { id: "bad-node", title: "A node that is not in the design", expected: "block", rule: "GG2",
    prose: "Move {{node:db9}} to NoSQL." },
  { id: "bad-multiply", title: "Multiplication sign", expected: "block", rule: "GG3",
    prose: "Scale {{node:api1}} out ×3." },
  { id: "bad-dozen", title: "Hidden count (\"a dozen replicas\")", expected: "block", rule: "NW",
    prose: "You would need a dozen replicas of {{node:api1}} to survive the surge." },
];
