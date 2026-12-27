-- Registry "Pantau dari Jauh" NayoServer.
-- Jalankan SEKALI di Supabase Dashboard -> SQL Editor (project yang sama
-- boleh, tabel ini terpisah total dari tabel Studio).
--
-- Isi tabel HANYA: nama pengguna -> alamat panel terakhir + hash SHA-256
-- bukti perangkat. Password admin lokal TIDAK PERNAH disimpan di sini.
--
-- Akses hanya lewat service_role key dari serverless function Vercel
-- (api/_registry.js). RLS aktif TANPA policy publik, jadi anon/authenticated
-- key tidak bisa membaca/menulis tabel ini sama sekali.

create table if not exists public.nayoserver_registry (
  username    text primary key
              check (username ~ '^[a-z0-9][a-z0-9_-]{2,29}$'),
  panel_url   text not null,
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  last_seen   timestamptz not null default now(),
  created_at  timestamptz not null default now()
);

alter table public.nayoserver_registry enable row level security;

-- Sengaja TIDAK ada policy: tanpa policy, RLS menolak semua akses dari
-- anon/authenticated. service_role melewati RLS dan hanya dipakai server.
