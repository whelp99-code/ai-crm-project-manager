import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { enrollOperator, writeNewOperatorEnrollment } from "./operator-auth-enrollment.js";

// Owner-run offline CLI. Credential values never appear in argv, output or errors.
try {
  const { values } = parseArgs({
    options: { input: { type: "string" }, state: { type: "string" }, role: { type: "string" } },
    strict: true, allowPositionals: false,
  });
  if (!values.input || !values.state) throw new Error("ENROLLMENT_ARGUMENTS_REQUIRED");
  if (values.role !== undefined && values.role !== "viewer") throw new Error("ENROLLMENT_ROLE_INVALID");
  const fd = openSync(values.input, constants.O_RDONLY | constants.O_NOFOLLOW);
  let input: unknown;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()
      || stat.size > 4096) throw new Error("PRIVATE_INPUT_REQUIRED");
    input = JSON.parse(readFileSync(fd, "utf8"));
  } finally { closeSync(fd); }
  if (values.role === "viewer") {
    const record = enrollOperator(input, Date.now());
    try {
      writeFileSync(values.state, `${JSON.stringify({ ...record, role: "viewer" })}\n`, { mode: 0o600, flag: "wx" });
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : "";
      if (code === "EEXIST") throw new Error("ALREADY_ENROLLED");
      throw error;
    }
  } else {
    writeNewOperatorEnrollment(values.state, input, Date.now());
  }
  process.stdout.write("OPERATOR_ENROLLED\n");
} catch {
  process.stderr.write("OPERATOR_ENROLLMENT_REJECTED\n");
  process.exitCode = 1;
}
