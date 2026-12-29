// Every help text of the app, in one place. An (i) holds optional explanation only: what a person needs in order to finish
// a step, and every warning, is always visible on the page.
import { Info } from "./components/Info";

/** one to three sentences each; `about` completes "About …", for screen readers */
const HELP = {
  // workload
  peak: ["the peak", "The highest traffic, as a multiple of normal traffic. Capacity and latency are checked at the peak."],
  payload: ["the payload", "The average size of a response. It drives data transfer cost and network limits."],
  latencyStat: ["the latency measure", "Mean is the average request. p95 means that 95 of 100 requests are at least this fast, and p99 means 99 of 100."],
  peakLength: ["the peak length", "How long one peak lasts. Longer peaks build larger backlogs, and cost more when extra capacity is billed only during peaks."],
  completionWindow: ["the time to clear a backlog", "The longest a queue may take to clear its backlog after a peak. The design fails if a queue needs longer."],
  peakBilling: ["billing of peak capacity", "Only during peaks: extra replicas are billed for peak hours, as with auto scaling. All month: every replica is always billed."],
  utilizationLimit: ["the utilization limit", "The highest utilization a component may reach at peak. Latency rises sharply close to 100%, so 70% leaves headroom in production."],
  transferOut: ["data sent out", "Adds the AWS charge for sending responses to the internet."],
  costModel: ["the cost model", "Real AWS charges uses AWS list prices and includes charges that a bill adds, such as logs and data transfer. Price chart only uses the built-in reference prices."],
  logs: ["logs", "The volume of logs that each service writes for one request. AWS bills logs per GB."],
  quota: ["the quota", "AWS limits what an account may use, and raises many limits on request. Enter the value from Service Quotas in your AWS account."],
  multiTenant: ["multi-tenant designs", "Several customers share this system. The design is then checked for components where one customer could slow down the others."],
  n1: ["the N+1 rule", "The design must still pass every check after any component loses one replica."],
  // a component
  replicas: ["replicas", "Identical instances that share the load. Two or more keep the component available when one fails."],
  hitRatio: ["the cache hit ratio", "The share of reads that the cache answers itself. 0.8 means that 80 of 100 reads never reach the database. Use a measured value where you have one."],
  fronts: ["the cached component", "The data store whose reads this cache answers. The reads it answers no longer reach that store."],
  measuredCapacity: ["measured capacity", "The highest rate that one replica sustained in a load test. It replaces the figure from the price chart, for this size only."],
  capacity: ["capacity", "The highest rate that one replica can sustain. Take it from a load test: it depends on your application."],
  dbConnections: ["database connections", "The connections that each replica keeps open to the database. The total is checked against the database's limit."],
  pooler: ["the connection pooler", "Shares a small number of database connections between many clients. It adds the cost of RDS Proxy, and lifts the connection limit."],
  zones: ["zones", "The number of Availability Zones that the replicas are spread over. It is used to estimate availability."],
  commitment: ["pricing", "Reserved instances and savings plans cost less in return for a commitment of one or three years. AWS can stop Spot instances at short notice."],
  standby: ["the standby", "A second instance in another Availability Zone that takes over if the first one fails. It is billed, but serves no traffic."],
  rateLimit: ["the rate limit", "Limits the requests of each customer, so that one customer cannot use all the capacity."],
  deadLetter: ["the dead-letter queue", "Keeps messages that fail repeatedly, so that they can be examined instead of being lost."],
  // its additional metrics
  directQueued: ["direct and queued utilization", "Utilization from requests that wait for an answer, and from work that comes out of a queue."],
  backlog: ["the backlog", "Work that is waiting in the queue at the end of a peak."],
  drain: ["the drain time", "How long the queue needs after a peak until it is empty again."],
  lag: ["lag", "The longest that one message waits in the queue."],
  // a connection
  callType: ["the call type", "Direct: the caller waits for the answer. Queued: the caller continues, and the work is done later."],
  callsPerRequest: ["calls per request", "Below 1, only a share of the requests continues on this connection. Above 1, each request makes several calls."],
  locality: ["locality", "Where the two components run. AWS charges for traffic between Availability Zones."],
  retryRate: ["the retry rate", "The share of calls that are sent again after a failure. Retries add load when a replica is lost."],
  // results
  availability: ["availability", "An estimate from the availability that AWS commits to for each component, and the number of zones. It does not cover faults in your own software."],
  spof: ["single points of failure", "Components with one replica and no standby. If one of them fails, requests that need it fail too."],
  assumptions: ["allowed assumptions", "Some designs only pass if an assumption holds. Allow it here if it is true for your system."],
  // AI settings
  key: ["the API key", "Create a separate key for this app and give it its own spend limit in the Anthropic Console. You can then revoke it without touching anything else."],
  remember: ["remembering the key", "Off: the key is forgotten when you close this tab. On: it stays in this browser until you remove it. Leave it off on a shared computer."],
  model: ["the model", "Sonnet costs less and suits most questions. Opus costs twice as much and can do better on hard ones. The figures in an answer always come from the engine, never from the model."],
  oneModel: ["the model", "This server offers one model. The figures in an answer always come from the engine, never from the model."],
  dailyLimit: ["the daily limit", "When your AI requests have cost this much in a day, answers come from code until midnight UTC. A request that has started may end slightly over it. It counts this browser only, so set a spend limit at Anthropic too."],
} as const satisfies Record<string, readonly [about: string, text: string]>;

export type HelpTopic = keyof typeof HELP;

/** The (i) beside a label. */
export function Help({ topic }: { topic: HelpTopic }) {
  const [about, text] = HELP[topic];
  return <Info about={about}>{text}</Info>;
}
