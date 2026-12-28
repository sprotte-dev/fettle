import { useState } from "react";
import { addLink, findInJira, linkTypes, openIssue, searchIssues, type Issue, type Link } from "../backend";
import { Picker, type Choice } from "../shared/Picker";
import { useChoices, useChoosing } from "../shared/pickers";
import type { Anchor } from "../shared/Popover";
import { announce, useSaved } from "../shared/saved";
import { StatusIcon } from "../shared/StatusIcon";
import { findKey, SHORTEST_QUERY, useJira } from "../shell/jira";

interface Props {
  issue: Issue;
  /** What is linked already. */
  links: Link[];
  anchor?: Anchor;
  onClose: () => void;
}

interface Relation {
  typeId: string;
  name: string;
  /** Whether the other issue does it to this one. */
  isInward: boolean;
}

/** Asks how the issue is related and then to which other one. */
export function LinkPicker(props: Props) {
  const { issue, anchor, onClose } = props;
  const [relation, setRelation] = useState<Relation>();
  const { choices, error } = useChoices(async () =>
    (await linkTypes()).flatMap(({ id, outward, inward }) => {
      const choice = (name: string, isInward: boolean): Choice<Relation> => ({
        id: `${id} ${name}`,
        label: name,
        value: { typeId: id, name, isInward },
      });
      return outward === inward
        ? [choice(outward, false)]
        : [choice(outward, false), choice(inward, true)];
    }),
  );

  if (relation) return <OtherIssuePicker {...props} relation={relation} />;
  return (
    <Picker
      label={`How is ${issue.key} linked?`}
      anchor={anchor}
      choices={choices}
      error={error}
      empty="Links are turned off in this Jira"
      onChoose={setRelation}
      onClose={onClose}
    />
  );
}

/** Finds saved issues first and then those that only Jira has, like the search does. */
function OtherIssuePicker(props: Props & { relation: Relation }) {
  const { issue, links, anchor, relation, onClose } = props;
  const { error, isBusy, run } = useChoosing(onClose);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<{ query: string; issues: Issue[] }>();
  const key = findKey(query, []);
  // Nothing contains a whole link.
  const text = key && query.includes("://") ? key : query.trim();
  const { value: found, error: searchError } = useSaved({
    key: query,
    read: async () => ({ query, issues: await searchIssues(text) }),
    isAffected: ({ issues }) => issues.length > 0,
  });
  // The last results stay until the next ones are there, so that the list does not flicker.
  if (found && found !== shown) setShown(found);
  const jira = useJira(text, findInJira);

  const linked = links.filter((link) => link.relation === relation.name);
  const excluded = new Set([issue.id, ...linked.map((link) => link.issue.id)]);
  const saved = shown?.issues ?? [];
  const isSaved = ({ id }: Issue) => saved.some((other) => other.id === id);
  const all = [...saved, ...(jira?.found ?? []).filter((other) => !isSaved(other))];

  const choices: Choice<{ key: string; id?: string }>[] = all
    .filter(({ id }) => !excluded.has(id))
    .map(({ id, key, summary, status }) => ({
      id,
      label: `${key} ${summary}`,
      icon: <StatusIcon category={status.category} />,
      value: { id, key },
    }));
  // Jira finds words, but no keys.
  const isKnown = [issue, ...all].some((other) => other.key === key);
  if (key && !isKnown) choices.push({ id: key, label: key, hint: "From Jira", value: { key } });
  const isSearching = text.length >= SHORTEST_QUERY && !jira;
  const isLoaded = shown !== undefined && (choices.length > 0 || !isSearching);

  async function link(other: { key: string; id?: string }) {
    const { typeId, isInward } = relation;
    const otherId = other.id ?? (await openIssue(other.key));
    if (otherId === issue.id) throw "An issue cannot be linked to itself.";
    const [from, to] = isInward ? [otherId, issue.id] : [issue.id, otherId];
    await addLink(typeId, from, to);
    await announce({ issues: [issue.id, otherId], lists: [], projects: false });
  }

  return (
    <Picker
      label={`${issue.key} ${relation.name}`}
      anchor={anchor}
      width={400}
      choices={isLoaded ? choices : undefined}
      find={() => (isLoaded ? choices : undefined)}
      onQuery={setQuery}
      error={searchError ?? error ?? (choices.length === 0 ? jira?.error : undefined)}
      empty="No other issue is saved. Type to search all of Jira"
      isBusy={isBusy}
      onChoose={(other) => {
        // The results may still belong to what was typed before.
        if (shown?.query === query) run(() => link(other));
      }}
      onClose={onClose}
    />
  );
}
