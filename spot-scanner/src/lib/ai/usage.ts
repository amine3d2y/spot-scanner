import { eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { aiUsage } from "../db/schema";

const today = () => new Date().toISOString().slice(0, 10);

export async function getTodayCalls(): Promise<number> {
  const [row] = await getDb().select().from(aiUsage).where(eq(aiUsage.day, today()));
  return row?.calls ?? 0;
}

/** Count a call as soon as it is made (also when the reply is unusable: it still costs money). */
export async function recordUsage(tokensIn: number, tokensOut: number, calls = 1) {
  await getDb().insert(aiUsage).values({ day: today(), calls, tokensIn, tokensOut })
    .onConflictDoUpdate({
      target: aiUsage.day,
      set: {
        calls: sql`${aiUsage.calls} + ${calls}`,
        tokensIn: sql`${aiUsage.tokensIn} + ${tokensIn}`,
        tokensOut: sql`${aiUsage.tokensOut} + ${tokensOut}`,
      },
    });
}
