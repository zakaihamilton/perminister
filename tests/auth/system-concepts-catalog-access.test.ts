import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProductAccessRole } from "../../src/lib/auth/access-roles";
import type { AuthRecord } from "../../src/lib/auth/domain";
import {
	MemoryStore,
	ORGANIZATION_ID,
	SUBJECT_ID,
	seedAuthorizationData,
} from "./helpers/memory-store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/storage/spaces", () => ({
	createSpacesAuthStoreFromEnv: () => mocks.store,
}));

const roleId = `role-${"a".repeat(32)}`;
const organizationMembershipId = "abababab-abab-4bab-8bab-abababababab";
const grantId = "bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc";
const productRecordId = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd";
const now = new Date().toISOString();

describe("System Concepts consumer catalog access", () => {
	let store: MemoryStore;
	let service: typeof import("../../src/lib/auth/service");

	beforeEach(async () => {
		vi.resetModules();
		store = new MemoryStore();
		seedAuthorizationData(store);
		mocks.store = store;
		service = await import("../../src/lib/auth/service");
	});

	function seedMember(roleCatalog: ProductAccessRole[]) {
		const scope = {
			kind: "product" as const,
			organizationId: ORGANIZATION_ID as never,
			productId: "systemconcepts",
		};
		store.seed({
			kind: "product",
			schemaVersion: 1,
			productRecordId: productRecordId as never,
			organizationId: ORGANIZATION_ID as never,
			productId: "systemconcepts",
			name: "System Concepts",
			description: "",
			websiteUrl: "https://systemconcepts.example",
			iconUrl: "",
			accessRoles: roleCatalog,
			createdBySubjectId: SUBJECT_ID as never,
			createdAt: now,
			updatedAt: now,
		} as unknown as AuthRecord);
		store.seed({
			kind: "organization-membership",
			schemaVersion: 1,
			organizationMembershipId: organizationMembershipId as never,
			organizationId: ORGANIZATION_ID as never,
			productId: "systemconcepts",
			subjectId: SUBJECT_ID as never,
			role: "member",
			status: "active",
			permissionGrants: [
				{
					kind: "membership",
					schemaVersion: 1,
					membershipId: grantId as never,
					subjectId: SUBJECT_ID as never,
					scope,
					grants: [
						{
							scope,
							actions: ["systemconcepts:access:teacher"],
						},
					],
					accessRole: { id: roleId, name: "Teacher", role: "teacher" },
					status: "active",
					createdAt: now,
					updatedAt: now,
				},
			],
			createdAt: now,
			updatedAt: now,
		} as AuthRecord);
	}

	const teacherRole: ProductAccessRole = {
		id: roleId,
		name: "Teacher",
		description: "Teaching access",
		role: "teacher",
		actions: ["systemconcepts:access:teacher"],
		scopeKinds: ["product"],
	};

	it("includes a current catalog role in live consumer session access", async () => {
		seedMember([teacherRole]);

		await expect(
			service.listConsumerOrganizationsForSubject(
				SUBJECT_ID as never,
				"systemconcepts",
				ORGANIZATION_ID,
			),
		).resolves.toMatchObject([
			{
				resourceRoles: [
					{
						role: "teacher",
						actions: ["systemconcepts:access:teacher"],
					},
				],
			},
		]);
	});

	it.each([
		["missing from the catalog", []],
		["retired", [{ ...teacherRole, deprecated: true }]],
		["unsupported app role", [{ ...teacherRole, role: "custom" }]],
	])("omits a grant that is %s", async (_label, catalog) => {
		seedMember(catalog as unknown as ProductAccessRole[]);

		await expect(
			service.listConsumerOrganizationsForSubject(
				SUBJECT_ID as never,
				"systemconcepts",
				ORGANIZATION_ID,
			),
		).resolves.toMatchObject([{ resourceRoles: [], permissions: [] }]);
	});
});
