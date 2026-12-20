import { describe, it, expect, vi, beforeEach } from "vitest";
import { NotFoundError } from "../../../src/utils/errors.js";

// ── db mock ───────────────────────────────────────────────────────────────────

function makeChain(result: unknown) {
  const chain: Record<string, unknown> = {};
  chain.from = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.orderBy = vi.fn().mockReturnValue(chain);
  chain.limit = vi.fn().mockReturnValue(chain);
  chain.offset = vi.fn().mockReturnValue(chain);
  chain.set = vi.fn().mockReturnValue(chain);
  chain.values = vi.fn().mockReturnValue(chain);
  chain.returning = vi.fn().mockResolvedValue(result);
  chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return chain;
}

const mockDb = {
  select: vi.fn(),
  update: vi.fn(),
  insert: vi.fn(),
  delete: vi.fn(),
};

vi.mock("../../../src/config/database.js", () => ({ db: mockDb }));
vi.mock("../../../src/database/schema.js", () => ({
  announcements: { id: "id", active: "active", expiresAt: "expiresAt", createdAt: "createdAt" },
}));
const mockCreateForActiveUsers = vi.fn().mockResolvedValue(0);
vi.mock("../../../src/modules/notifications/notification.service.js", () => ({
  notificationService: { createForActiveUsers: mockCreateForActiveUsers },
}));
vi.mock("../../../src/audit/index.js", () => ({ auditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../../src/utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn() },
}));

const { AnnouncementService } = await import(
  "../../../src/modules/announcements/announcement.service.js"
);

// ── helpers ───────────────────────────────────────────────────────────────────

function makeRow(overrides = {}) {
  return {
    id: "ann-1",
    title: "Maintenance window",
    message: "We will be down for 10 minutes",
    priority: "high",
    active: true,
    createdAt: new Date("2024-06-01T00:00:00Z"),
    expiresAt: null,
    ...overrides,
  };
}

// ── tests ─────────────────────────────────────────────────────────────────────

const ADMIN_ID = "00000000-0000-0000-0000-0000000000ad";

describe("AnnouncementService", () => {
  let service: InstanceType<typeof AnnouncementService>;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new AnnouncementService();
  });

  // ── listActive ────────────────────────────────────────────────────────────

  describe("listActive()", () => {
    it("returns active, non-expired announcements", async () => {
      const row = makeRow();
      mockDb.select.mockReturnValueOnce(makeChain([row]));

      const result = await service.listActive();

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("ann-1");
      expect(result[0].active).toBe(true);
    });

    it("returns an empty array when no active announcements exist", async () => {
      mockDb.select.mockReturnValueOnce(makeChain([]));

      const result = await service.listActive();

      expect(result).toHaveLength(0);
    });
  });

  // ── listAll ───────────────────────────────────────────────────────────────

  describe("listAll()", () => {
    it("returns paginated results with total count", async () => {
      const row = makeRow({ active: false });
      mockDb.select
        .mockReturnValueOnce(makeChain([{ value: 3 }]))
        .mockReturnValueOnce(makeChain([row]));

      const result = await service.listAll({ page: 1, limit: 10 });

      expect(result.total).toBe(3);
      expect(result.announcements).toHaveLength(1);
    });

    it("applies correct offset for page 2", async () => {
      mockDb.select
        .mockReturnValueOnce(makeChain([{ value: 10 }]))
        .mockReturnValueOnce(makeChain([]));

      await service.listAll({ page: 2, limit: 5 });

      const rowChain = mockDb.select.mock.results[1].value;
      expect(rowChain.offset).toHaveBeenCalledWith(5);
    });
  });

  // ── create ────────────────────────────────────────────────────────────────

  describe("create()", () => {
    it("inserts the announcement and logs an audit event", async () => {
      const row = makeRow();
      const { auditLog } = await import("../../../src/audit/index.js");
      mockDb.insert.mockReturnValue(makeChain([row]));

      const result = await service.create({
        title: "Maintenance window",
        message: "We will be down for 10 minutes",
        priority: "high",
        active: true,
        expiresAt: undefined,
      }, ADMIN_ID);

      expect(result.id).toBe("ann-1");
      expect(auditLog).toHaveBeenCalledWith(
        "announcement.created",
        expect.objectContaining({ announcementId: "ann-1", actorId: ADMIN_ID }),
      );
    });
  });

  // ── notification fan-out (#812) ───────────────────────────────────────────

  describe("notification fan-out (#812)", () => {
    const base = {
      title: "Maintenance window",
      message: "We will be down for 10 minutes",
      active: true,
      expiresAt: undefined,
    };

    it.each(["high", "urgent"] as const)(
      "fans out a %s announcement in one batched call",
      async (priority) => {
        mockDb.insert.mockReturnValue(makeChain([makeRow({ priority })]));

        await service.create({ ...base, priority });

        expect(mockCreateForActiveUsers).toHaveBeenCalledTimes(1);
        expect(mockCreateForActiveUsers).toHaveBeenCalledWith({
          type: "announcement",
          title: "Maintenance window",
          message: "We will be down for 10 minutes",
        });
      },
    );

    it("does not notify for normal priority announcements", async () => {
      mockDb.insert.mockReturnValue(makeChain([makeRow({ priority: "normal" })]));

      await service.create({ ...base, priority: "normal" });

      expect(mockCreateForActiveUsers).not.toHaveBeenCalled();
    });

    it("does not notify for an inactive urgent announcement", async () => {
      mockDb.insert.mockReturnValue(
        makeChain([makeRow({ priority: "urgent", active: false })]),
      );

      await service.create({ ...base, priority: "urgent", active: false });

      expect(mockCreateForActiveUsers).not.toHaveBeenCalled();
    });

    it("does not notify for an urgent announcement that is already expired", async () => {
      const expiresAt = new Date(Date.now() - 60_000);
      mockDb.insert.mockReturnValue(
        makeChain([makeRow({ priority: "urgent", expiresAt })]),
      );

      await service.create({ ...base, priority: "urgent", expiresAt });

      expect(mockCreateForActiveUsers).not.toHaveBeenCalled();
    });

    it("still returns the announcement when fan-out fails", async () => {
      mockDb.insert.mockReturnValue(makeChain([makeRow({ priority: "urgent" })]));
      mockCreateForActiveUsers.mockRejectedValueOnce(new Error("db down"));

      const result = await service.create({ ...base, priority: "urgent" });

      expect(result.id).toBe("ann-1");
    });

    it("truncates messages longer than the notification limit", async () => {
      const long = "x".repeat(6000);
      mockDb.insert.mockReturnValue(
        makeChain([makeRow({ priority: "urgent", message: long })]),
      );

      await service.create({ ...base, priority: "urgent", message: long });

      const sent = mockCreateForActiveUsers.mock.calls[0][0].message as string;
      expect(sent).toHaveLength(5000);
    });

    it("never re-notifies on update, even when escalating to urgent", async () => {
      mockDb.update.mockReturnValue(makeChain([makeRow({ priority: "urgent" })]));

      await service.update("ann-1", { priority: "urgent" });

      expect(mockCreateForActiveUsers).not.toHaveBeenCalled();
    });
  });

  // ── update ────────────────────────────────────────────────────────────────

  describe("update()", () => {
    it("returns the updated announcement", async () => {
      const row = makeRow({ title: "Updated title" });
      mockDb.update.mockReturnValue(makeChain([row]));

      const result = await service.update("ann-1", { title: "Updated title" }, ADMIN_ID);

      expect(result.title).toBe("Updated title");
    });

    it("throws NotFoundError when announcement does not exist", async () => {
      mockDb.update.mockReturnValue(makeChain([]));

      await expect(service.update("missing", { title: "x" }, ADMIN_ID)).rejects.toThrow(NotFoundError);
    });
  });
});
