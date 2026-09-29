"""User account and session service logic."""

from typing import Dict, Optional

class UserService:
    def __init__(self) -> None:
        self._users: Dict[str, Dict[str, str]] = {}

    def register_user(self, user_id: str, email: str, role: str = "member") -> Dict[str, str]:
        if not user_id or not email:
            raise ValueError("user_id and email are required")
        if user_id in self._users:
            raise KeyError(f"User {user_id} already exists")
        
        user_record = {"user_id": user_id, "email": email, "role": role}
        self._users[user_id] = user_record
        return user_record

    def get_user(self, user_id: str) -> Optional[Dict[str, str]]:
        return self._users.get(user_id)
