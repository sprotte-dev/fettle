export function Problem({ text, hint }: { text: string | undefined; hint?: string }) {
  return (
    text && (
      <p className="problem" role="alert">
        {text} {hint}
      </p>
    )
  );
}
