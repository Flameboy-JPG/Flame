/** Mirrors REPORT_CATEGORIES in server/routes/moderation.ts. Child safety is
 * listed first and worded plainly, because the person who needs it is the
 * least likely to go hunting for the right label. */
export const REPORT_CATEGORY_OPTIONS = [
  {
    value: "child_safety",
    label: "Child safety",
    sub: "An adult is being creepy, asking for photos, or pushing to meet",
  },
  { value: "harassment", label: "Harassment or bullying" },
  { value: "sexual_content", label: "Sexual content" },
  { value: "violence", label: "Violence or threats" },
  { value: "spam", label: "Spam or scam" },
  { value: "other", label: "Something else" },
];
export const REPORT_CATEGORY_LABELS: Record<string, string> = Object.fromEntries(
  REPORT_CATEGORY_OPTIONS.map((o) => [o.value, o.label]),
);
