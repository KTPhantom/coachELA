"""Unit tests for UserService."""

import unittest
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from app.service import UserService

class TestUserService(unittest.TestCase):
    def setUp(self):
        self.service = UserService()

    def test_register_and_get_user(self):
        user = self.service.register_user("u1", "u1@example.com")
        self.assertEqual(user["email"], "u1@example.com")
        self.assertEqual(self.service.get_user("u1"), user)

    def test_duplicate_user_raises(self):
        self.service.register_user("u1", "u1@example.com")
        with self.assertRaises(KeyError):
            self.service.register_user("u1", "u2@example.com")

if __name__ == "__main__":
    unittest.main()
