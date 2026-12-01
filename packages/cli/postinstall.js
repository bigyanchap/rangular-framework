// The install note: printed once, right after the CLI is installed.
// It only prints. It reads nothing, writes nothing, and a failure
// here must never fail the install itself.
try {
  console.log(`
You are all set. Rangular is ready.

New versions, new lessons and fixes are announced here first:
X (twitter): @bigyan_chap
GitHub: github.com/bigyanchap
LinkedIn: https://www.linkedin.com/in/bigyanchap/

Built and maintained by Bigyan Chapagain. Issues and ideas are welcome.`);
} catch {
  // Silent by design: the note is a courtesy, not a step.
}
