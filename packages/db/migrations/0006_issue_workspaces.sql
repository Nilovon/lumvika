ALTER TABLE "issues" ADD COLUMN "origin_session_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "origin_key" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "repository" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "repository_branch" text;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_origin_session_id_fkey" FOREIGN KEY ("origin_session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issues_origin_session_idx" ON "issues" USING btree ("origin_session_id") WHERE (origin_session_id IS NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX "issues_workspace_origin_key" ON "issues" USING btree ("workspace_id","origin_key") WHERE (origin_key IS NOT NULL);--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_origin_key_check" CHECK ((origin_key IS NULL) OR (char_length(origin_key) <= 100));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_repository_check" CHECK ((repository IS NULL) OR (char_length(repository) <= 1000));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_repository_branch_check" CHECK ((repository_branch IS NULL) OR (char_length(repository_branch) <= 200));