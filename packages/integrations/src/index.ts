// Bringing real systems in: infrastructure code to a design, metrics to calibration, bills to a comparison. Pure
// functions on text the caller has read: nothing here opens a file or a connection, so the browser, the server and the
// command line share it.
export * from "./text";
export * from "./draft";
export * from "./terraform";
export * from "./compose";
export * from "./metrics";
export * from "./bill";
export * from "./check";
export * from "./aws";
export * from "./report";
