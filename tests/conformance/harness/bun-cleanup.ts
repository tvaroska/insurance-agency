import { afterAll } from "bun:test";
import { stopAllServices } from "./service";

afterAll(async () => {
  await stopAllServices();
});
