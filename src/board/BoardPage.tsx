import { Message, Page } from "../shared/Page";

/** Step 7C shows the columns and cards here. */
export function BoardPage({ title }: { title: string }) {
  return (
    <Page title={title}>
      <Message title="Boards come later" />
    </Page>
  );
}
