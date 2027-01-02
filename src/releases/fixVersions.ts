import { listFields, type Edit } from "../backend";

export const FIX_VERSIONS = "fixVersions";

interface Version {
  id: string;
  name: string;
}

/** Leaves the other releases of the issue as they are. */
export async function fixVersionsEdit(
  account: string,
  added: Version[],
  removed: Version[],
): Promise<Edit> {
  const field = (await listFields(account)).find((field) => field.id === FIX_VERSIONS);
  const pick = ({ id, name }: Version) => ({ id, name });
  return {
    field: "entries",
    value: {
      id: FIX_VERSIONS,
      name: field?.name ?? "Fix versions",
      type: "versions",
      added: added.map(pick),
      removed: removed.map(pick),
    },
  };
}
