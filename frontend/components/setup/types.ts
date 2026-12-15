import type { RxMedication } from "@/lib/types";

export interface SetupMed extends RxMedication {
  ring_color: string;
  chime_id: string;
  strip_url: string | null;
}
