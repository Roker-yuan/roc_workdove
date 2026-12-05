package main

import (
	"bufio"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

const extensionOrigin = "chrome-extension://aoicloljbjniinabnidgebdeoandekpl/"
const maxSize = 128 * 1024

type connectionFile struct {
	Port   int    `json:"port"`
	Secret string `json:"secret"`
}

type handshake struct {
	Nonce string `json:"nonce,omitempty"`
	Proof string `json:"proof,omitempty"`
}

func main() {
	if len(os.Args) < 2 || os.Args[1] != extensionOrigin {
		return
	}
	var size uint32
	if binary.Read(os.Stdin, binary.LittleEndian, &size) != nil || size == 0 || size > maxSize {
		return
	}
	request := make([]byte, size)
	if _, err := io.ReadFull(os.Stdin, request); err != nil || !json.Valid(request) {
		return
	}
	response, err := exchange(request)
	if err != nil {
		response = []byte(`{"error":"app_unavailable"}`)
	}
	if binary.Write(os.Stdout, binary.LittleEndian, uint32(len(response))) == nil {
		_, _ = os.Stdout.Write(response)
	}
}

func exchange(request []byte) ([]byte, error) {
	config, err := os.UserConfigDir()
	if err != nil {
		return nil, err
	}
	file, err := os.ReadFile(filepath.Join(config, "WorkDove", "bridge.json"))
	if err != nil {
		return nil, err
	}
	var connection connectionFile
	if err := json.Unmarshal(file, &connection); err != nil {
		return nil, err
	}
	secret, err := hex.DecodeString(connection.Secret)
	if err != nil || len(secret) != 32 || connection.Port < 1 || connection.Port > 65535 {
		return nil, errors.New("invalid connection")
	}

	conn, err := net.DialTimeout("tcp4", "127.0.0.1:"+strconv.Itoa(connection.Port), time.Second)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		return nil, err
	}
	reader := bufio.NewScanner(conn)
	reader.Buffer(make([]byte, 4096), maxSize)
	writer := json.NewEncoder(conn)
	var challenge [32]byte
	if _, err := rand.Read(challenge[:]); err != nil {
		return nil, err
	}
	nonce := hex.EncodeToString(challenge[:])
	if err := writer.Encode(handshake{Nonce: nonce}); err != nil {
		return nil, err
	}
	var reply handshake
	if !reader.Scan() || json.Unmarshal(reader.Bytes(), &reply) != nil ||
		!hmac.Equal([]byte(reply.Proof), []byte(proof(secret, "desktop:", nonce))) {
		return nil, errors.New("invalid desktop proof")
	}
	if err := writer.Encode(struct {
		Proof   string          `json:"proof"`
		Request json.RawMessage `json:"request"`
	}{proof(secret, "host:", nonce), request}); err != nil {
		return nil, err
	}
	if !reader.Scan() || !json.Valid(reader.Bytes()) {
		return nil, errors.New("invalid response")
	}
	return reader.Bytes(), nil
}

func proof(secret []byte, label string, nonce string) string {
	mac := hmac.New(sha256.New, secret)
	_, _ = io.WriteString(mac, label+nonce)
	return hex.EncodeToString(mac.Sum(nil))
}
