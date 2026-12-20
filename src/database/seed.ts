import { createHash } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { and, eq } from "drizzle-orm";
import { db } from "../config/database.js";
import { users, courses, enrollments, quizzes } from "./schema.js";

/**
 * Deterministic, valid Stellar public key for a seeded demo user (#815).
 *
 * Derived from a fixed label rather than Keypair.random() so reruns produce
 * the same address — which is what lets the unique stellar_address
 * constraint + onConflictDoNothing make user seeding idempotent. The secret
 * half is never used: these accounts are DB fixtures only.
 */
function seedStellarAddress(label: string): string {
  const rawSeed = createHash("sha256")
    .update(`chainlearn-seed:${label}`)
    .digest();
  return Keypair.fromRawEd25519Seed(rawSeed).publicKey();
}

type UserInsert = typeof users.$inferInsert;
type CourseInsert = typeof courses.$inferInsert;

/** Insert the user unless one with the same stellarAddress exists; return its row either way. */
async function upsertUser(values: UserInsert & { stellarAddress: string }) {
  await db.insert(users).values(values).onConflictDoNothing({
    target: users.stellarAddress,
  });
  const [row] = await db
    .select()
    .from(users)
    .where(eq(users.stellarAddress, values.stellarAddress));
  return row;
}

/** Courses have no natural unique key, so match on title to stay idempotent. */
async function upsertCourse(values: CourseInsert & { title: string }) {
  const [existing] = await db
    .select()
    .from(courses)
    .where(eq(courses.title, values.title))
    .limit(1);
  if (existing) return existing;
  const [created] = await db.insert(courses).values(values).returning();
  return created;
}

async function seed() {
  console.log("Seeding database...");

  // Seed users (Alice is the initial admin account; Bob remains a regular learner)
  const alice = await upsertUser({
    stellarAddress: seedStellarAddress("alice"),
    displayName: "Alice Learner",
    background: "Software engineer exploring blockchain",
    learningGoal: "Master Stellar smart contracts",
    pace: "fast",
    credits: 100,
    isAdmin: true,
  });

  const bob = await upsertUser({
    stellarAddress: seedStellarAddress("bob"),
    displayName: "Bob Builder",
    background: "Student new to crypto",
    learningGoal: "Understand DeFi basics",
    pace: "medium",
    credits: 50,
  });

  // Seed courses
  const course1 = await upsertCourse({
    title: "Introduction to Stellar",
    description:
      "Learn the fundamentals of the Stellar network, including accounts, transactions, and the consensus protocol.",
    difficulty: "beginner",
  });

  const course2 = await upsertCourse({
    title: "Soroban Smart Contracts 101",
    description:
      "Build your first smart contract on Soroban. Covers Rust basics, contract lifecycle, and testing.",
    difficulty: "intermediate",
  });

  await upsertCourse({
    title: "DeFi on Stellar",
    description:
      "Explore decentralized finance primitives on Stellar: AMMs, lending protocols, and liquidity pools.",
    difficulty: "advanced",
  });

  // Seed enrollments (unique on user_id + course_id)
  await db
    .insert(enrollments)
    .values([
      { userId: alice.id, courseId: course1.id },
      { userId: alice.id, courseId: course2.id },
      { userId: bob.id, courseId: course1.id },
    ])
    .onConflictDoNothing();

  // Seed a quiz (skipped if Alice's module-1 quiz already exists)
  const [existingQuiz] = await db
    .select({ id: quizzes.id })
    .from(quizzes)
    .where(
      and(
        eq(quizzes.courseId, course1.id),
        eq(quizzes.moduleId, "module-1"),
        eq(quizzes.generatedFor, alice.id),
      ),
    )
    .limit(1);

  if (!existingQuiz) await db.insert(quizzes).values({
    courseId: course1.id,
    moduleId: "module-1",
    questions: [
      {
        id: "q1",
        text: "What consensus protocol does Stellar use?",
        options: [
          "Proof of Work",
          "Stellar Consensus Protocol (SCP)",
          "Proof of Stake",
          "Delegated PoS",
        ],
        correctIndex: 1,
      },
      {
        id: "q2",
        text: "What is the native token of the Stellar network?",
        options: ["ETH", "SOL", "XLM", "BTC"],
        correctIndex: 2,
      },
      {
        id: "q3",
        text: "Which operation creates a new account on Stellar?",
        options: ["Payment", "CreateAccount", "ManageData", "SetOptions"],
        correctIndex: 1,
      },
    ],
    generatedFor: alice.id,
  });

  console.log("Seed complete.");
  process.exit(0);
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
