import { PrismaService } from '../src/database/prisma.service.js';

const testDatabaseUrl = process.env.PLANORA_TEST_DATABASE_URL;

it.skipIf(!testDatabaseUrl)('preserves absolute timestamps when PostgreSQL starts a session in Asia/Kolkata', async () => {
  const url = new URL(testDatabaseUrl!);
  url.searchParams.set('options', '-c timezone=Asia/Kolkata');
  vi.stubEnv('DATABASE_URL', url.toString());

  const db = new PrismaService();
  try {
    const time = new Date('2035-01-02T16:30:00+05:30');
    const [row] = await db.$queryRaw<{ zone: string; instant: Date; epoch: number }[]>`
      SELECT current_setting('TimeZone') AS zone, ${time}::timestamptz AS instant,
        extract(epoch FROM ${time}::timestamptz)::double precision AS epoch`;

    expect(row).toEqual({ zone: 'UTC', instant: time, epoch: time.getTime() / 1000 });
  } finally {
    vi.unstubAllEnvs();
    await db.$disconnect();
  }
});
