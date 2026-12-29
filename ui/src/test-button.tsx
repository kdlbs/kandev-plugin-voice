import type { ComponentType, ReactNode } from "react";
import { host } from "./host";

export function TestButton({
  children,
  touch,
  recording,
  disabled,
  onClick,
}: {
  children: ReactNode;
  touch?: boolean;
  recording?: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const Button = host().ui.Button as ComponentType<Record<string, unknown>> | undefined;
  const props = {
    type: "button" as const,
    disabled,
    onClick,
    className: "kv-test-button",
    style: {
      minHeight: touch ? 32 : 28,
      display: "inline-flex",
      alignItems: "center",
      gap: 6,
      flexShrink: 0,
    },
  };
  if (Button)
    return (
      <Button {...props} size="sm" variant={recording ? "destructive" : "outline"}>
        {children}
      </Button>
    );
  return (
    <button
      {...props}
      style={{
        ...props.style,
        paddingInline: 12,
        border: "1px solid var(--border)",
        borderRadius: 6,
        background: "var(--background)",
      }}
    >
      {children}
    </button>
  );
}
