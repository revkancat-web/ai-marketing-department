"""Encrypted connection storage: one row per Google account, no token disclosure."""
from __future__ import annotations

import json
import unittest
import uuid

from backend.app import token_store
from backend.app.config import settings
from tests._support import IsolatedSettings

ADS = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/adwords"


class TokenStoreTests(IsolatedSettings, unittest.TestCase):
    SECRET = "1//store-test-refresh-token-DO-NOT-LEAK"

    def test_refresh_token_is_encrypted_at_rest(self):
        token_store.save("sub-1", "a@example.com", self.SECRET, ADS)
        raw = settings.token_db_path.read_bytes()
        self.assertNotIn(self.SECRET.encode(), raw)
        self.assertNotIn(b"store-test-refresh", raw)

    def test_public_listing_never_contains_tokens(self):
        token_store.save("sub-1", "a@example.com", self.SECRET, ADS)
        rows = token_store.list_public()
        self.assertEqual(set(rows[0]), {"connection_id", "email", "ads_scope_granted", "connected_at", "updated_at"})
        dumped = json.dumps(rows)
        self.assertNotIn(self.SECRET, dumped)
        self.assertNotIn("token", dumped.lower())
        self.assertTrue(rows[0]["ads_scope_granted"])

    def test_same_google_account_is_one_connection(self):
        first = token_store.save("sub-1", "a@example.com", self.SECRET, ADS)
        second = token_store.save("sub-1", "renamed@example.com", "1//newer-token", ADS)
        self.assertEqual(first, second)
        rows = token_store.list_public()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["email"], "renamed@example.com")
        self.assertEqual(token_store.get_refresh_token(first), "1//newer-token")

    def test_distinct_google_accounts_are_separate_connections(self):
        a = token_store.save("sub-1", "a@example.com", self.SECRET, ADS)
        b = token_store.save("sub-2", "b@example.com", "1//other", ADS)
        self.assertNotEqual(a, b)
        self.assertEqual(len(token_store.list_public()), 2)
        self.assertEqual(token_store.get_refresh_token(b), "1//other")

    def test_reconsent_without_refresh_token_keeps_existing_token(self):
        cid = token_store.save("sub-1", "a@example.com", self.SECRET, ADS)
        token_store.save("sub-1", "a@example.com", None, ADS)
        self.assertEqual(token_store.get_refresh_token(cid), self.SECRET)

    def test_new_connection_requires_refresh_token(self):
        with self.assertRaises(token_store.StorageError):
            token_store.save("sub-new", "n@example.com", None, ADS)
        self.assertEqual(token_store.list_public(), [])

    def test_missing_key_is_a_storage_error(self):
        settings.token_encryption_key = ""
        with self.assertRaises(token_store.StorageError):
            token_store.save("sub-1", "a@example.com", self.SECRET, ADS)

    def test_scope_flag_reflects_missing_ads_permission(self):
        token_store.save("sub-1", "a@example.com", self.SECRET, "openid email")
        self.assertFalse(token_store.list_public()[0]["ads_scope_granted"])

    def test_delete_and_malformed_ids(self):
        cid = token_store.save("sub-1", "a@example.com", self.SECRET, ADS)
        for bad in ("not-a-uuid", "../connections", "", "1 OR 1=1"):
            self.assertFalse(token_store.delete(bad))
            self.assertIsNone(token_store.get_refresh_token(bad))
        self.assertFalse(token_store.delete(str(uuid.uuid4())))
        self.assertTrue(token_store.delete(cid))
        self.assertEqual(token_store.list_public(), [])
        self.assertFalse(token_store.delete(cid))


if __name__ == "__main__":
    unittest.main()
