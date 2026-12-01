#!/usr/bin/env sh
set -eu

if [ "$#" -ne 1 ]; then
  echo 'Usage: staging-control-tls.sh /absolute/path/control-tls' >&2
  exit 1
fi

destination=$1
case "$destination" in /*) ;; *) echo 'Use an absolute directory path' >&2; exit 1;; esac
umask 077
mkdir "$destination"
temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT HUP INT TERM

openssl req -x509 -newkey rsa:3072 -nodes -days 365 -subj '/CN=Bulgaria staging control CA' \
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -keyout "$temporary/ca.key" -out "$destination/ca.pem"
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=edge' \
  -keyout "$destination/edge.key" -out "$temporary/edge.csr"
printf '%s\n' 'subjectAltName=DNS:edge' 'extendedKeyUsage=serverAuth' > "$temporary/edge.ext"
openssl x509 -req -in "$temporary/edge.csr" -CA "$destination/ca.pem" -CAkey "$temporary/ca.key" \
  -CAserial "$temporary/ca.srl" -CAcreateserial -days 365 -extfile "$temporary/edge.ext" -out "$destination/edge.pem"
chmod 644 "$destination/ca.pem"
openssl verify -verify_hostname edge -CAfile "$destination/ca.pem" "$destination/edge.pem"
