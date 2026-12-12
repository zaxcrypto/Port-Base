"use client";

import { Lock } from "lucide-react";
import { useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { invalidateSharedFetch } from "@/lib/api/shared-fetch";
import { BIO_MAX_LENGTH, DISPLAY_NAME_MAX_LENGTH } from "@/lib/profile-fields";
import { ProfileWizardSheet } from "./profile-wizard-sheet";

export interface EditProfileWizardProps {
  isOpen: boolean;
  onClose: () => void;
  username: string;
  displayName: string;
  bio: string | null;
  onSaved?: (saved: { displayName: string; bio: string | null }) => void;
}

/** Shared Edit Profile wizard, display name + bio; the @username stays permanent. */
export function EditProfileWizard({
  isOpen,
  onClose,
  username,
  displayName,
  bio,
  onSaved,
}: EditProfileWizardProps) {
  const [name, setName] = useState(displayName);
  const [bioText, setBioText] = useState(bio ?? "");
  const [saving, setSaving] = useState(false);

  // Re-seed the form each time the sheet opens (derived-state-on-open pattern).
  const [wasOpen, setWasOpen] = useState(false);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setName(displayName);
      setBioText(bio ?? "");
    }
  }

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: name.trim() || undefined,
          bio: bioText,
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        bio?: string | null;
        error?: { message?: string };
      } | null;
      if (!res.ok) {
        toast.error(body?.error?.message || "Couldn't update profile");
        return;
      }
      invalidateSharedFetch("/api/me");
      invalidateSharedFetch("/api/profile");
      toast.success("Profile updated");
      onSaved?.({ displayName: name.trim(), bio: body?.bio ?? null });
      onClose();
    } catch {
      toast.error("Couldn't update profile");
    } finally {
      setSaving(false);
    }
  };

  return (
    <ProfileWizardSheet isOpen={isOpen} onClose={onClose} title="Edit Profile">
      {/* Display name */}
      <div className="space-y-1.5">
        <label htmlFor="edit-display-name" className="text-xs font-semibold text-muted-foreground">
          Display name
        </label>
        <input
          id="edit-display-name"
          type="text"
          value={name}
          maxLength={DISPLAY_NAME_MAX_LENGTH}
          onChange={(e) => setName(e.target.value)}
          className="h-11 w-full rounded-2xl border border-input bg-card px-3.5 text-sm font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        />
      </div>

      {/* Bio */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label htmlFor="edit-bio" className="text-xs font-semibold text-muted-foreground">
            Bio
          </label>
          <span className="text-[11px] font-medium text-muted-foreground fazer-num">
            {bioText.length}/{BIO_MAX_LENGTH}
          </span>
        </div>
        <textarea
          id="edit-bio"
          value={bioText}
          maxLength={BIO_MAX_LENGTH}
          rows={3}
          onChange={(e) => setBioText(e.target.value)}
          className="w-full resize-none rounded-2xl border border-input bg-card px-3.5 py-2.5 text-sm font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        />
      </div>

      {/* Fazer ID, permanent */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-muted-foreground">Fazer ID</span>
          <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground">
            <Lock className="size-2.5" />
            <span>Permanent</span>
          </span>
        </div>
        <div className="flex h-11 w-full items-center justify-between rounded-2xl border border-border/70 bg-muted/40 px-3.5 text-sm font-semibold text-foreground">
          <span>@{username}</span>
          <Lock className="size-3.5 text-muted-foreground" />
        </div>
        <p className="text-[11.5px] text-muted-foreground">
          Fazer IDs are permanent and cannot be changed.
        </p>
      </div>

      <button
        type="button"
        onClick={handleSave}
        disabled={saving}
        className="h-11 w-full rounded-full bg-theme-btn text-white text-[13.5px] font-semibold tracking-tight hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-60 select-none"
      >
        {saving ? "Saving…" : "Save"}
      </button>
    </ProfileWizardSheet>
  );
}
