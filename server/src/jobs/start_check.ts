// Imported first by runner.ts, so the check runs before any other module opens the database (core/start_guard.ts).
import { requireStartable } from "../core/start_guard";

requireStartable("jobs");
