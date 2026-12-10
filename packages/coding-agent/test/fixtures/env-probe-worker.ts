import "../../src/thread/subagent-worker-entry";
import { logger } from "@oh-my-pi/pi-utils";

logger.debug("env-probe: done", { path: process.env.PATH ?? null });
