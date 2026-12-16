-- Forward-only migration for distributed D1 rate limiting and one-time personal org tracking.
create table if not exists "rateLimit" (
  "id" text not null primary key,
  "key" text not null,
  "count" integer not null,
  "lastRequest" integer not null
);

create unique index if not exists "rateLimit_key_uidx" on "rateLimit" ("key");

create table if not exists "personalOrgProvisioned" (
  "userId" text not null primary key references "user" ("id") on delete cascade,
  "organizationId" text not null,
  "provisionedAt" date not null
);
