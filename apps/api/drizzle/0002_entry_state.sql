CREATE TABLE "entry_state" (
	"entry_id" text PRIMARY KEY NOT NULL,
	"status" text,
	"visibility" text DEFAULT 'private' NOT NULL,
	"axes" text[] DEFAULT '{}'::text[] NOT NULL,
	"axes_by" text,
	"topics" text[] DEFAULT '{}'::text[] NOT NULL,
	"topics_by" text,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"tags_by" text,
	"resaved_count" integer DEFAULT 0 NOT NULL,
	"last_event_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "entry_state" ADD CONSTRAINT "entry_state_entry_id_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "entry_state_axes_idx" ON "entry_state" USING gin ("axes");--> statement-breakpoint
CREATE INDEX "entry_state_topics_idx" ON "entry_state" USING gin ("topics");--> statement-breakpoint
CREATE INDEX "entry_state_tags_idx" ON "entry_state" USING gin ("tags");--> statement-breakpoint
CREATE INDEX "entry_state_status_idx" ON "entry_state" USING btree ("status");--> statement-breakpoint
CREATE INDEX "entries_title_trgm_idx" ON "entries" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "entries_body_trgm_idx" ON "entries" USING gin ("body" gin_trgm_ops);