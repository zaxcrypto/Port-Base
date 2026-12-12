-- Removes corrupted peer-to-peer notifications whose stored actor is the row's own
-- recipient (e.g. "Dev sent you a message" inside Dev's own drawer). These rows were
-- produced when a conversation-level dedupe key collided across send directions and
-- the conflict update rewrote title/sender metadata while keeping the original
-- recipient's user_id. Only self-attributed rows are unambiguously corrupted.
delete from notifications
where metadata->>'category' in ('chat', 'call')
  and metadata->'sender'->>'userId' = user_id;
