/*
 * Bundled deterministic Knowledge Plane index snapshot.
 * Source: ntwrkfx/knowledge at revision 6445cf68166287531a36bad82f3c169c74131663.
 * authority_effect: NONE. This is a projection snapshot, not live authority.
 */
const EDGEFACTORY_KNOWLEDGE_INDEX = Object.freeze({
  schema: "KnowledgePlaneIndex/v1",
  authority_effect: "NONE",
  snapshot: {
    repository: "ntwrkfx/knowledge",
    revision: "6445cf68166287531a36bad82f3c169c74131663",
    path: "index/knowledge-objects.yaml",
    captured_at: "2026-12-31",
  },
  records: [
    {
      knowledge_id: "continuous-work.agent-governance.v1",
      title: "Foundational Agent Governance v1",
      authority_effect: "NONE",
      source_authority_class: "NORMATIVE",
      source_repository: "ntwrkfx/continuous-work",
      source_path: "contracts/agent-governance/FOUNDATIONAL-AGENT-GOVERNANCE-v1.md",
      source_revision: "95a126bd0863ab51882ea234e0ee2c6fdb384952",
      source_mutability: "IMMUTABLE_REVISION",
      mutable_claim_policy: "FRESH_OWNER_REQUIRED",
    },
    {
      knowledge_id: "repo.continuous-work.agent-governance",
      title: "Continuous Work agent governance binding",
      authority_effect: "NONE",
      source_authority_class: "REPOSITORY_BINDING",
      source_repository: "ntwrkfx/continuous-work",
      source_path: ".governance/agent-governance.yaml",
      source_revision: "bc995af62af8cef6f5455a0bb771f9605ee901f9",
      source_mutability: "IMMUTABLE_REVISION",
      mutable_claim_policy: "FRESH_OWNER_REQUIRED",
      source_ref: "work/bootstrap-governance-20260901",
      integration_state: "MERGED",
    },
    {
      knowledge_id: "repo.harness.agent-governance",
      title: "Harness agent governance binding",
      authority_effect: "NONE",
      source_authority_class: "REPOSITORY_BINDING",
      source_repository: "ntwrkfx/harness",
      source_path: ".governance/agent-governance.yaml",
      source_revision: "36bcbdc291e2ec0fae0832e46a88d6976b62f31b",
      source_mutability: "IMMUTABLE_REVISION",
      mutable_claim_policy: "FRESH_OWNER_REQUIRED",
      source_ref: "main",
      integration_state: "MERGED",
    },
    {
      knowledge_id: "repo.skills.agent-governance",
      title: "Skills agent governance binding",
      authority_effect: "NONE",
      source_authority_class: "REPOSITORY_BINDING",
      source_repository: "ntwrkfx/skills",
      source_path: ".governance/agent-governance.yaml",
      source_revision: "d3ed78de8b9b5103fedfca9f97073ffaa343e77a",
      source_mutability: "IMMUTABLE_REVISION",
      mutable_claim_policy: "FRESH_OWNER_REQUIRED",
      source_ref: "main",
      integration_state: "MERGED",
    },
    {
      knowledge_id: "repo.methods.agent-governance",
      title: "Methods agent governance binding",
      authority_effect: "NONE",
      source_authority_class: "REPOSITORY_BINDING",
      source_repository: "ntwrkfx/methods",
      source_path: ".governance/agent-governance.yaml",
      source_revision: "3a8739f1b5ab30cdbbaf3df05f02248c78d4561c",
      source_mutability: "IMMUTABLE_REVISION",
      mutable_claim_policy: "FRESH_OWNER_REQUIRED",
      source_ref: "main",
      integration_state: "MERGED",
    },
    {
      knowledge_id: "repo.operator.agent-governance",
      title: "Operator agent governance binding",
      authority_effect: "NONE",
      source_authority_class: "REPOSITORY_BINDING",
      source_repository: "ntwrkfx/operator",
      source_path: ".governance/agent-governance.yaml",
      source_revision: "325d115d8fd7c6bfdc3e31a0569f7c67b2d37cbc",
      source_mutability: "IMMUTABLE_REVISION",
      mutable_claim_policy: "FRESH_OWNER_REQUIRED",
      source_ref: "main",
      integration_state: "MERGED",
    },
    {
      knowledge_id: "repo.project-registry.agent-governance",
      title: "Project Registry agent governance binding",
      authority_effect: "NONE",
      source_authority_class: "REPOSITORY_BINDING",
      source_repository: "ntwrkfx/project-registry",
      source_path: ".governance/agent-governance.yaml",
      source_revision: "f7c94aba88f6ef60276ec48c3ecd89721d917b2c",
      source_mutability: "IMMUTABLE_REVISION",
      mutable_claim_policy: "FRESH_OWNER_REQUIRED",
      source_ref: "main",
      integration_state: "MERGED",
    },
    {
      knowledge_id: "repo.hermes-mcp.agent-governance",
      title: "Hermes MCP agent governance binding",
      authority_effect: "NONE",
      source_authority_class: "REPOSITORY_BINDING",
      source_repository: "ntwrkfx/hermes-mcp",
      source_path: ".governance/agent-governance.yaml",
      source_revision: "718c571b3b4fd9ba70d9f420af307e698b8fcad3",
      source_mutability: "IMMUTABLE_REVISION",
      mutable_claim_policy: "FRESH_OWNER_REQUIRED",
      source_ref: "main",
      integration_state: "MERGED",
    },
    {
      knowledge_id: "repo.estate-history.agent-governance",
      title: "Estate History agent governance binding",
      authority_effect: "NONE",
      source_authority_class: "REPOSITORY_BINDING",
      source_repository: "ntwrkfx/estate-history",
      source_path: ".governance/agent-governance.yaml",
      source_revision: "bf9c2bae2c1d6b82e78f855b99065a307bf353c7",
      source_mutability: "IMMUTABLE_REVISION",
      mutable_claim_policy: "FRESH_OWNER_REQUIRED",
      source_ref: "main",
      integration_state: "MERGED",
    },
  ],
});

const EdgeFactoryKnowledge = (() => {
  const index = EDGEFACTORY_KNOWLEDGE_INDEX;
  const records = Array.isArray(index.records) ? index.records.slice() : [];
  const resolve = (knowledgeId) =>
    records.find((record) => record.knowledge_id === knowledgeId) || null;
  const search = (query) => {
    const needle = String(query || "").trim().toLowerCase();
    if (!needle) return records.slice();
    return records.filter((record) =>
      [
        record.knowledge_id,
        record.title,
        record.source_repository,
        record.source_path,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  };
  const sourceUrl = (record) =>
    record
      ? `https://github.com/${record.source_repository}/blob/${record.source_revision}/${record.source_path}`
      : "";
  return { index, records, resolve, search, sourceUrl };
})();
