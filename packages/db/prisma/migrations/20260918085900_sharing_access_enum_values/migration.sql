-- New enum values, isolated in their own migration.
--
-- PostgreSQL forbids using a value added by ALTER TYPE ... ADD VALUE inside the
-- same transaction that added it, and Prisma runs each migration file in one
-- transaction. Shipping these alongside the tables that reference them made the
-- migration fail partway through. They must stay alone in this file.

ALTER TYPE "LobbyAccessPolicy" ADD VALUE IF NOT EXISTS 'REQUEST_ACCESS';
ALTER TYPE "LobbyUserStatus" ADD VALUE IF NOT EXISTS 'REQUESTED';
ALTER TYPE "LobbyUserStatus" ADD VALUE IF NOT EXISTS 'DENIED';
