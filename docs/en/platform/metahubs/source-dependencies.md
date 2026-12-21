---
description: Compose a metahub from immutable published versions and review source updates before applying them.
---

# Published Metahub Source Dependencies

> **Verification status:** Focused backend/frontend tests pass for source-version impact preview and atomic publication-fork compare/update. The `mmoomm-pa8-20261220-06` clean-target import also verified the 24-metahub linked graph. This page documents the source-management workflow; it does not claim separate browser acceptance of every authoring interaction.

## What a source dependency means

![Metahub publication version list used to identify a pinned source version.](../../.gitbook/assets/platform/publication-versions.png)

A metahub source dependency connects the current metahub to a selected publication version from another metahub. The dependency records the source metahub, publication, exact publication version, snapshot SHA-256, namespace, update policy, required flag, and order. The selected publication snapshot is the dependency boundary; edits to an unpublished branch do not silently change the consumer.

Manage dependencies from **Metahub → Sources**. The source metahub, publication, and version must be selected explicitly. The namespace is validated, and the backend checks access to both metahubs and validates the source graph before saving the link. Source graphs must remain acyclic and are bounded to 1,000 nodes. A dependency cannot be removed while another metahub still depends on it.

This is separate from a workspace package configured under **Resources → Packages**. Workspace packages describe executable/runtime imports; published metahub dependencies compose versioned configuration snapshots.

## Pinned and tracked updates

| Policy     | Meaning                                                                                                                                         |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **pinned** | Keep the exact publication version and snapshot hash. A newer publication may be shown as available, but the source is not moved automatically. |
| **track**  | Show when the publication has a newer active version. Tracking is a prompt to review an update; it does not apply one automatically.            |

For a tracked dependency, choose **Review update to latest**. The server compares the current and target publication versions and returns a preview fingerprint. Applying the reviewed update submits that fingerprint and the dependency's expected version. If either changed after the preview, the backend rejects the stale update and the user must review again.

Changing a dependency's namespace, policy, required state, or ordering is also an explicit, version-checked update. The dependency screen uses the shared metahub list and form patterns; it does not edit the source publication.

## Forking a publication

Copying a metahub from a publication uses an exact publication version and its verified source graph as the starting snapshot for a new metahub. The new metahub is editable independently; subsequent edits to the original source are not pushed into the fork. This is useful when a team wants to take ownership of a starting configuration. Use a source dependency when the consumer should retain a reviewed relationship to a published source.

The current fork path requires the publication fork to represent one branch. It validates the selected version and recursively resolved source graph before copying.

## Source references

-   Backend routes and graph checks: <code>packages/universo-react-metahubs-backend/src/domains/metahubs/</code>
-   Publication snapshot and fork handling: <code>packages/universo-react-metahubs-backend/src/domains/publications/</code> and <code>src/domains/metahubs/services/MetahubPublicationForkService.ts</code>
-   Management UI: <code>packages/universo-react-metahubs-frontend/src/domains/metahubs/ui/MetahubSourcesPage.tsx</code>
-   [Metahub Packages](./packages.md) and [Publications](../publications.md)
