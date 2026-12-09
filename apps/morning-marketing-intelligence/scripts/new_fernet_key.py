"""Prints a new Fernet key for TOKEN_ENCRYPTION_KEY. Run once; store the key only in .env."""
from cryptography.fernet import Fernet

if __name__ == "__main__":
    print(Fernet.generate_key().decode("ascii"))
