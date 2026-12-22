// Four questions for people who tried Titian (docs/testers.md).
import type { Metadata } from "next";
import { Feedback } from "@/components/Feedback";

export const metadata: Metadata = { title: "Tell us what went wrong · Titian" };

export default function FeedbackPage() {
  return (
    <div className="page">
      <div className="page-head">
        <p className="kicker" suppressHydrationWarning data-i18n="">Feedback</p>
        <h1 suppressHydrationWarning data-i18n="">What went wrong?</h1>
        <p className="lede" suppressHydrationWarning data-i18n="feedbackLede">
          You tried Titian: thank you. Where you stopped or had to guess helps us more than a compliment.
        </p>
      </div>
      <Feedback />
    </div>
  );
}
