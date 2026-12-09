-- Sharing (team invites, co-owners, lobby transfer), the REQUEST_ACCESS policy,
-- account suspension, and AES-128 HLS key storage.
--
-- The new enum VALUES live in the preceding migration
-- (20260918085900_sharing_access_enum_values) on purpose: PostgreSQL will not
-- let a value added by ALTER TYPE ... ADD VALUE be used in the same
-- transaction, and mixing those statements with the rest of this file made the
-- migration abort partway, leaving the tables created but their foreign keys
-- missing. Keeping them in their own migration is the documented workaround.

CREATE TYPE "AccountStatus" AS ENUM ('ACTIVE', 'SUSPENDED');
CREATE TYPE "LobbyTeamInviteStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED');
CREATE TYPE "LobbyTransferStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'EXPIRED');

-- === Account suspension ===
ALTER TABLE "Account"
  ADD COLUMN "status" "AccountStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "suspendedAt" TIMESTAMP(3),
  ADD COLUMN "suspendReason" TEXT;

-- === Lobby co-ownership ===
ALTER TABLE "LobbyTeamMember"
  ADD COLUMN "isOwner" BOOLEAN NOT NULL DEFAULT false;

-- === Request-access metadata on the visitor row ===
ALTER TABLE "LobbyUser"
  ADD COLUMN "requestedAt" TIMESTAMP(3),
  ADD COLUMN "requestName" TEXT,
  ADD COLUMN "requestMessage" TEXT,
  ADD COLUMN "reviewedAt" TIMESTAMP(3),
  ADD COLUMN "reviewedByUserId" TEXT;

ALTER TABLE "LobbyUser"
  ADD CONSTRAINT "LobbyUser_reviewedByUserId_fkey"
  FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "LobbyUser_lobbyId_status_idx" ON "LobbyUser"("lobbyId", "status");

-- === Encrypted HLS keys + private storage flag ===
ALTER TABLE "Media"
  ADD COLUMN "hlsKey" TEXT,
  ADD COLUMN "hlsKeyVersion" INTEGER,
  ADD COLUMN "privateStorage" BOOLEAN NOT NULL DEFAULT false;

-- === Team invites ===
CREATE TABLE "LobbyTeamInvite" (
  "id" TEXT NOT NULL,
  "lobbyId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "roleId" TEXT,
  "isOwner" BOOLEAN NOT NULL DEFAULT false,
  "token" TEXT NOT NULL,
  "status" "LobbyTeamInviteStatus" NOT NULL DEFAULT 'PENDING',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "invitedById" TEXT,
  "acceptedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LobbyTeamInvite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LobbyTeamInvite_token_key" ON "LobbyTeamInvite"("token");
CREATE UNIQUE INDEX "LobbyTeamInvite_lobbyId_email_key" ON "LobbyTeamInvite"("lobbyId", "email");
CREATE INDEX "LobbyTeamInvite_lobbyId_idx" ON "LobbyTeamInvite"("lobbyId");
CREATE INDEX "LobbyTeamInvite_accountId_idx" ON "LobbyTeamInvite"("accountId");
CREATE INDEX "LobbyTeamInvite_email_idx" ON "LobbyTeamInvite"("email");

ALTER TABLE "LobbyTeamInvite"
  ADD CONSTRAINT "LobbyTeamInvite_lobbyId_fkey" FOREIGN KEY ("lobbyId") REFERENCES "Lobby"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "LobbyTeamInvite_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "LobbyTeamInvite_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "TeamRole"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "LobbyTeamInvite_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- === Lobby transfer ===
CREATE TABLE "LobbyTransfer" (
  "id" TEXT NOT NULL,
  "lobbyId" TEXT NOT NULL,
  "fromAccountId" TEXT NOT NULL,
  "toEmail" TEXT NOT NULL,
  "toAccountId" TEXT,
  "token" TEXT NOT NULL,
  "status" "LobbyTransferStatus" NOT NULL DEFAULT 'PENDING',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "requestedById" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LobbyTransfer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LobbyTransfer_token_key" ON "LobbyTransfer"("token");
CREATE INDEX "LobbyTransfer_lobbyId_idx" ON "LobbyTransfer"("lobbyId");
CREATE INDEX "LobbyTransfer_fromAccountId_idx" ON "LobbyTransfer"("fromAccountId");
CREATE INDEX "LobbyTransfer_toEmail_idx" ON "LobbyTransfer"("toEmail");

ALTER TABLE "LobbyTransfer"
  ADD CONSTRAINT "LobbyTransfer_lobbyId_fkey" FOREIGN KEY ("lobbyId") REFERENCES "Lobby"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "LobbyTransfer_fromAccountId_fkey" FOREIGN KEY ("fromAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "LobbyTransfer_toAccountId_fkey" FOREIGN KEY ("toAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "LobbyTransfer_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
