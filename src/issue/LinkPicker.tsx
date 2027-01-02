import { useState } from "react";
import { addLink, linkTypes, openIssue, type Issue, type Link } from "../backend";
import { Picker, type Choice } from "../shared/Picker";
import { useChoices, useChoosing } from "../shared/pickers";
import type { Anchor } from "../shared/Popover";
import { announce, useAccount } from "../shared/saved";
import { StatusIcon } from "../shared/StatusIcon";
import { useIssueSearch } from "./useIssueSearch";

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
  const account = useAccount();
  const { issue, anchor, onClose } = props;
  const [relation, setRelation] = useState<Relation>();
  const { choices, error } = useChoices(async () =>
    (await linkTypes(account)).flatMap(({ id, outward, inward }) => {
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

function OtherIssuePicker(props: Props & { relation: Relation }) {
  const { issue, links, anchor, relation, onClose } = props;
  const account = useAccount();
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  const [query, setQuery] = useState("");
  const { key, issues: all, ...search } = useIssueSearch(query);

  const linked = links.filter((link) => link.relation === relation.name);
  const excluded = new Set([issue.id, ...linked.map((link) => link.issue.id)]);

  const choices: Choice<{ key: string; id?: string }>[] = all
    .filter(({ id }) => !excluded.has(id))
    .map(({ id, key, summary, status }) => ({
      id,
      label: `${key} ${summary}`,
      icon: <StatusIcon status={status} />,
      value: { id, key },
    }));
  // Jira finds words, but no keys.
  const isKnown = [issue, ...all].some((other) => other.key === key);
  if (key && !isKnown) choices.push({ id: key, label: key, hint: "From Jira", value: { key } });
  const isLoaded = !search.isLoading && (choices.length > 0 || !search.isAskingJira);

  async function link(other: { key: string; id?: string }, isOpen: () => boolean) {
    const { typeId, isInward } = relation;
    const otherId = other.id ?? (await openIssue(account, other.key));
    if (!isOpen()) return;
    if (otherId === issue.id) throw "An issue cannot be linked to itself.";
    const [from, to] = isInward ? [otherId, issue.id] : [issue.id, otherId];
    await addLink(account, typeId, from, to);
    await announce(account, { issues: [issue.id, otherId], lists: [], projects: false });
  }

  return (
    <Picker
      label={`${issue.key} ${relation.name}`}
      anchor={anchor}
      width={400}
      choices={isLoaded ? choices : undefined}
      find={() => (isLoaded ? choices : undefined)}
      onQuery={(query) => {
        clearError();
        setQuery(query);
      }}
      error={search.error ?? error ?? (choices.length === 0 ? search.jiraError : undefined)}
      empty="No other issue is saved. Type to search all of Jira"
      isBusy={isBusy}
      onChoose={(other) => {
        if (search.isCurrent) void run((isOpen) => link(other, isOpen));
      }}
      onClose={onClose}
    />
  );
}
