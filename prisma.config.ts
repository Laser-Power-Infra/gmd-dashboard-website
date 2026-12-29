import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// DATABASE_URL goes through a connection pooler, which can keep Prisma's migration lock after a build has ended; every
// later build then stops with P1002. The lock guards nothing behind a pooler, so it is not taken.
process.env.PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK ??= '1';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env['DATABASE_URL'],
  },
});
