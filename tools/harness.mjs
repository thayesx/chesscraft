/**
 * Shared prelude for the balance tools.
 *
 * A long unattended run must not die to one orphaned promise: an engine that
 * gets SIGKILLed mid-flight can reject a promise nobody ends up holding (the
 * pool has already healed and retried by then), and Node's default response is
 * to take the whole process down -- which is how a 120-position preference run
 * died at position 29. Tools log it and keep going; the server keeps Node's
 * default, since silently swallowed rejections are worse in a service.
 */
process.on('unhandledRejection', (err) => {
  console.error(`\n   [harness] orphaned rejection, continuing: ${err?.message || err}`)
})
