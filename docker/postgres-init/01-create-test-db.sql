-- Separate database for the API test suite, so tests never touch dev data.
-- Runs only when the Postgres volume is first created.
CREATE DATABASE hivelive_test OWNER hivelive;
-- Scratch database Prisma uses when diffing migrations (never holds real data).
CREATE DATABASE hivelive_shadow OWNER hivelive;
