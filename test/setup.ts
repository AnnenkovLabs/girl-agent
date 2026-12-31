import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// подключается первым: тесты не должны трогать настоящие профили
process.env.GIRL_AGENT_DATA = mkdtempSync(path.join(os.tmpdir(), "ga-test-"));
