ALTER TABLE "entry_state" ADD COLUMN "view_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "entry_state" ADD COLUMN "last_viewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "entry_state" ADD COLUMN "hype_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "entry_state" ADD COLUMN "hype_up_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "entry_state" ADD COLUMN "hype_down_at" timestamp with time zone;