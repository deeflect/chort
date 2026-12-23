import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { motion, MotionConfig } from "motion/react";
import { transition } from "../motion";
import { fixture } from "../fixtures";

export function Welcome() {
  const [saved, setSaved] = useState(false);
  return (
    <MotionConfig reducedMotion="user">
      <main className="grid min-h-dvh content-center justify-items-start gap-4 p-8">
        <h1 className="text-3xl">{fixture.title}</h1>
        <motion.button
          transition={transition}
          whileTap={{ scale: 0.98 }}
          onClick={() => setSaved(!saved)}
        >
          {saved ? "Saved" : "Save draft"} <ArrowRight size={16} aria-hidden="true" />
        </motion.button>
      </main>
    </MotionConfig>
  );
}
